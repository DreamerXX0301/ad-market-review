import { requestKey } from "../../lib/api";
import type { AIAttachmentInput, AIProvider } from "./aiTypes";

export const ATTACHMENT_ACCEPT =
  ".png,.jpg,.jpeg,.webp,.pdf,.txt,.md,.markdown,.csv,.tsv,.json,.docx";
export function attachmentAccept(provider?: AIProvider) {
  const caps = provider?.capabilities;
  return ATTACHMENT_ACCEPT.split(",")
    .filter((extension) => {
      if (extension === ".pdf") return caps?.pdf === true;
      return attachmentType(extension)?.startsWith("image/")
        ? caps?.images === true
        : caps?.text_files === true;
    })
    .join(",");
}
const mediaTypes: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};
export interface AIDraftAttachment {
  id: string;
  size: number;
  input: AIAttachmentInput;
}
export function attachmentSize(size: number) {
  return size >= 1048576
    ? `${(size / 1048576).toFixed(1)} MB`
    : `${Math.max(1, Math.ceil(size / 1024))} KB`;
}
export function attachmentType(name: string) {
  return mediaTypes[name.split(".").pop()?.toLowerCase() || ""];
}
export function attachmentLimits(provider?: AIProvider) {
  const c = provider?.capabilities;
  return {
    count: c?.max_files ?? 3,
    one: c?.max_file_bytes ?? 5242880,
    total: c?.max_total_bytes ?? 10485760,
  };
}
export function attachmentLimitLabel(bytes: number) {
  return bytes < 1048576
    ? attachmentSize(bytes)
    : Number((bytes / 1048576).toFixed(2)) + " MB";
}
function sizeIssue(items: { size: number }[], provider?: AIProvider) {
  const limits = attachmentLimits(provider);
  if (items.length > limits.count)
    return "每次最多添加 " + limits.count + " 个附件。";
  if (items.reduce((sum, item) => sum + item.size, 0) > limits.total)
    return "这次附件合计不能超过 " + attachmentLimitLabel(limits.total) + "。";
  if (items.some((item) => item.size > limits.one))
    return "超过了单个附件 " + attachmentLimitLabel(limits.one) + " 的限制。";
  return "";
}
export function attachmentIssue(
  items: { size: number; input: Pick<AIAttachmentInput, "media_type"> }[],
  provider?: AIProvider,
): string {
  const over = sizeIssue(items, provider);
  if (over) return over;
  const caps = provider?.capabilities;
  if (!caps && items.length) return "尚未读取附件能力，请先选择模型。";
  if (
    caps?.pdf === false &&
    items.some((item) => item.input.media_type === "application/pdf")
  )
    return "当前模型不支持 PDF，请移除或切换模型。";
  if (
    caps?.text_files === false &&
    items.some(
      (item) =>
        item.input.media_type !== "application/pdf" &&
        !item.input.media_type.startsWith("image/"),
    )
  )
    return "当前模型不支持文字附件，请移除或切换模型。";
  if (
    items.some((item) => item.input.media_type.startsWith("image/")) &&
    !provider?.capabilities?.images
  )
    return "当前模型不支持图片，请选用文字资料或切换支持图片的模型。";
  return "";
}
// Draft bytes stay in component memory; persistence starts only with an explicit send.
export async function readAttachmentFiles(
  files: File[],
  existing: AIDraftAttachment[],
  provider?: AIProvider,
): Promise<{ added: AIDraftAttachment[]; duplicates: string[] }> {
  for (const file of files) {
    if (!attachmentType(file.name))
      throw new Error(
        `暂不支持 ${file.name}。请在附件面板核对当前模型支持的格式。`,
      );
    if (!file.size) throw new Error(`${file.name} 是空文件。`);
    const problem = attachmentIssue(
      [{ size: file.size, input: { media_type: attachmentType(file.name) } }],
      provider,
    );
    if (problem) throw new Error(file.name + " · " + problem);
  }
  // Drag/drop and clipboard input bypass the file picker's accept list.
  const issue = attachmentIssue(
    [
      ...existing,
      ...files.map((file) => ({
        size: file.size,
        input: { media_type: attachmentType(file.name) },
      })),
    ],
    provider,
  );
  if (issue) throw new Error(issue);
  const ids = files.map(() => requestKey());
  const added = await Promise.all(
    files.map(async (file, index) => {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () =>
          resolve(String(reader.result || "").split(",", 2)[1] || "");
        reader.onerror = () =>
          reject(new Error(`${file.name} 读取失败，请重新添加。`));
        reader.onabort = () => reject(new Error("附件读取已取消。"));
        reader.readAsDataURL(file);
      });
      if (!data) throw new Error(`${file.name} 读取失败。`);
      return {
        id: ids[index],
        size: file.size,
        input: {
          name: file.name,
          media_type: attachmentType(file.name),
          data_base64: data,
        },
      };
    }),
  );
  const all = [...existing];
  const duplicates: string[] = [];
  for (const item of added) {
    const match = all.find(
      (file) =>
        file.size === item.size &&
        file.input.data_base64 === item.input.data_base64,
    );
    if (match) {
      duplicates.push(
        `${item.input.name} 与 ${match.input.name} 内容相同，已跳过重复文件。`,
      );
    } else all.push(item);
  }
  return { added: all.slice(existing.length), duplicates };
}
export function safeAttachmentUrl(url?: string) {
  return url &&
    /^\/api\/v1\/ai\/sessions\/[a-zA-Z0-9_-]+\/messages\/[a-zA-Z0-9_-]+\/attachments\/[a-zA-Z0-9_-]+$/.test(
      url,
    )
    ? url
    : "";
}
