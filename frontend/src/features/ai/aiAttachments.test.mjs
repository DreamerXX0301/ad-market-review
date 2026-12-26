import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ts from 'typescript';
const code = ts.transpileModule(await fs.readFile(new URL('./aiAttachments.ts', import.meta.url), 'utf8'), {compilerOptions:{module:ts.ModuleKind.ES2022,target:ts.ScriptTarget.ES2022}}).outputText;
const moduleUrl=source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
const ids=moduleUrl('export const requestKey=()=>"draft-attachment"');
const {attachmentType,attachmentIssue,attachmentAccept,readAttachmentFiles,safeAttachmentUrl} = await import(moduleUrl(code.replace('"../../lib/api"',JSON.stringify(ids))));
let reads=0;
globalThis.FileReader=class {
  readAsDataURL(file){ reads++; this.result='data:'+file.type+';base64,'+(file.data||'aGVsbG8='); queueMicrotask(()=>this.onload()); }
};
const txt={name:'财报摘要.MD',type:'',size:5};
const provider={capabilities:{images:true,max_files:3,max_file_bytes:5242880,max_total_bytes:10485760}};
const {added:items}=await readAttachmentFiles([txt],[],provider);
assert.equal(items[0].id,'draft-attachment');
assert.equal(items[0].input.media_type,'text/markdown');
assert.equal(items[0].input.data_base64,'aGVsbG8=');
assert.equal(items[0].input.name,txt.name);
assert.equal(attachmentType('K线.JPEG'),'image/jpeg');
assert.equal(attachmentType('quote.svg'),undefined);
const before=reads;
for (const files of [
 [{name:'bad.svg',size:7}], [{name:'bad.txt',size:0}], [{name:'big.png',size:5242881}],
 Array.from({length:4},()=>txt), Array.from({length:3},()=>({...txt,size:4000000})),
]) await assert.rejects(readAttachmentFiles(files,[],provider));
assert.equal(reads,before,'Invalid uploads are rejected before bytes are read');
const image=[{input:{media_type:'image/png'}}];
assert.match(attachmentIssue(image,{capabilities:{images:false}}),/不支持图片/);
assert.equal(attachmentIssue(image,provider),'');
assert.equal(attachmentIssue(items,{capabilities:{images:false}}),'');
assert.equal(safeAttachmentUrl('/api/v1/ai/sessions/ai-session_abc/messages/m_123/attachments/a-1'),'/api/v1/ai/sessions/ai-session_abc/messages/m_123/attachments/a-1');
for (const url of ['javascript:alert(1)','https://evil.test/a','//evil.test/a','/api/v1/ai/sessions/../messages/a/attachments/b','data:image/svg+xml;base64,x','/api/v1/ai/sessions/a/messages/b/attachments/c?evil=1']) assert.equal(safeAttachmentUrl(url),'');
console.log('AI attachment selection, model compatibility and safe links passed');

const strict={capabilities:{images:true,max_files:1,max_file_bytes:4,max_total_bytes:8}};
assert.match(attachmentIssue(items,strict),/单个附件/);
assert.match(attachmentIssue([...items,...items],strict),/最多添加 1 个/);
assert.match(attachmentIssue(items,{capabilities:{text_files:false}}),/文字附件/);
assert.match(attachmentIssue([{size:4,input:{media_type:"application\/pdf"}}],{capabilities:{pdf:false}}),/不支持 PDF/);
await assert.rejects(readAttachmentFiles([txt],[],strict),/单个附件/);

assert.equal(attachmentAccept(undefined),'');
const textOnly=attachmentAccept({capabilities:{images:false,text_files:true,pdf:true}});
assert.doesNotMatch(textOnly,/png|jpg|webp/);
assert.match(textOnly,/pdf/);
assert.match(textOnly,/docx/);
assert.equal(attachmentAccept({capabilities:{images:true,pdf:false,text_files:false}}),'.png,.jpg,.jpeg,.webp');
assert.match(attachmentIssue(items),/尚未读取/);
await assert.rejects(readAttachmentFiles([{name:'drop.png',size:5}],[],{capabilities:{images:false}}),/不支持图片/);
await assert.rejects(readAttachmentFiles([txt],[],undefined),/尚未读取/);
assert.equal(reads,before,'Unsupported pasted or dropped files must stay unread');

const renamed=await readAttachmentFiles([{...txt,name:"另一份.md"}],items,provider);
assert.match(renamed.duplicates[0],/另一份.md 与 财报摘要.MD 内容相同/);
assert.equal(renamed.added.length,0);
const batch=await readAttachmentFiles([txt,{...txt,name:"另一份.txt"},{...txt,data:"d29ybGQ="}],[],provider);
assert.match(batch.duplicates[0],/内容相同/);
assert.equal(batch.added.length,2);
assert.equal(batch.added[0].input.name,txt.name);
assert.equal(batch.added[1].input.name,txt.name);
assert.notEqual(batch.added[0].input.data_base64,batch.added[1].input.data_base64);
await assert.rejects(readAttachmentFiles([{...txt,name:"截图.png"}],[],{capabilities:{images:false}}),/截图.png.*不支持图片/);
