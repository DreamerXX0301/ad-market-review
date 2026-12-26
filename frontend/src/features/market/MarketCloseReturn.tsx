import { useEffect, useState } from "react";
import { ErrorBox, Loading, Modal } from "../../components/UI";
import { useApi } from "../../lib/api";
import {
  boundDesk,
  boundReview,
  closePath,
  deskPath,
  type Desk,
} from "../desk/deskData";
import { ReviewContent, type Review } from "./MainlineReview";
import { readMarketChapter } from "./reviewNavigation";

type Props = { date: string; onStock: (code: string) => void };

// Resolve an archived close from its day. A link never supplies a snapshot id.
// Keep both reads inside the dialog so the ordinary overview has no extra load.
function LinkedReview({ date, onStock }: Props) {
  const desk = useApi<Desk>(deskPath(date, "000001.SH", "D"));
  const source = !desk.error
    ? boundDesk(desk.data, date, "000001.SH", "D")
    : null;
  const id = source?.review_snapshot_id ?? null;
  const path = closePath(date, id);
  const archive = useApi<Review>(path);
  const review = boundReview(archive.data, date, id);
  const refresh = () => {
    desk.reload();
    if (path) archive.reload();
  };
  if (desk.error || archive.error)
    return <ErrorBox message={desk.error || archive.error} retry={refresh} />;
  if (
    (!desk.data && desk.loading) ||
    (path && !archive.data && archive.loading)
  )
    return <Loading />;
  if (!source || (path && !review))
    return (
      <ErrorBox
        message="收盘来源与所选日期不一致，请重新核对。"
        retry={refresh}
      />
    );
  if (!path || !review || !id)
    return (
      <div className="cycle-review-toolbar">
        <p role="status">{date} 尚无可核验的正式收盘留档。</p>
        <button type="button" disabled={desk.loading} onClick={refresh}>
          重新读取
        </button>
      </div>
    );
  return (
    <div className="cycle-review-body">
      <ReviewContent
        date={date}
        snapshotId={id}
        data={review}
        onStock={onStock}
        loading={desk.loading || archive.loading}
        reload={refresh}
      />
    </div>
  );
}

export default function MarketCloseReturn(props: Props) {
  const { date } = props;
  const [chapter, setChapter] = useState(() => readMarketChapter(date));
  useEffect(() => {
    const sync = () => setChapter(readMarketChapter(date));
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, [date]);
  if (!chapter) return null;
  function close() {
    setChapter(undefined);
    if (!readMarketChapter(date)) return;
    const params = new URLSearchParams(window.location.hash.split("?")[1]);
    params.delete("panel");
    window.history.replaceState(window.history.state, "", "#market?" + params);
  }
  return (
    <Modal title={`主线复盘 · ${date}`} wide escapeUnderStock onClose={close}>
      <div className="modal-body">
        <LinkedReview {...props} />
      </div>
    </Modal>
  );
}
