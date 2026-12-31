import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { lazy, Suspense } from "react";
const Md = lazy(() => import("./Markdown"));
import { Download, Paperclip, X } from "lucide-react";
import { addFiles, download, getFile } from "./storage";
import type { Attachment } from "./model";
import { t } from "./i18n";
export { addFiles };
/** The highlighter stroke that marks where you are, sliding to the chosen tab. */
export function Marker() {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const box = el.parentElement!;
    function place() {
      const on = box.querySelector<HTMLElement>(
        '[aria-current="page"], [aria-selected="true"]',
      );
      el.style.opacity = on ? "" : "0";
      if (!on) return;
      el.style.width = on.offsetWidth + "px";
      el.style.height = on.offsetHeight + "px";
      el.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(box);
    return () => observer.disconnect();
  });
  return <i className="marker" aria-hidden ref={ref} />;
}
export function Markdown({ body }: { body: string }) {
  return (
    <div className="md">
      <Suspense fallback={body}>
        <Md body={body} />
      </Suspense>
    </div>
  );
}
function FileCard({ file, remove }: { file: Attachment; remove?: () => void }) {
  const [url, set] = useState("");
  const [fail, error] = useState(false);
  const [show, view] = useState(false);
  useEffect(() => {
    if (!/^image\/(png|jpeg|webp|gif|avif)$/i.test(file.type)) return;
    let live = true;
    getFile(file)
      .then((s) => {
        if (live) set("data:" + file.type + ";base64," + s);
      })
      .catch(() => error(true));
    return () => {
      live = false;
    };
  }, [file]);
  async function save() {
    try {
      const raw = atob(await getFile(file));
      await download(
        file.name,
        new Blob([Uint8Array.from(raw, (c) => c.charCodeAt(0))], {
          type: "application/octet-stream",
        }),
      );
    } catch {
      error(true);
    }
  }
  return (
    <div className="file">
      {url && (
        <button onClick={() => view(true)}>
          <img src={url} alt={file.name} />
        </button>
      )}
      <button className="file-name" title={file.name} onClick={save}>
        {fail ? t("附件读取失败") : file.name}
      </button>
      <button className="icon" title={t("另存为")} onClick={save}>
        <Download size={15} />
      </button>
      {remove && (
        <button className="icon" title={t("移除附件")} onClick={remove}>
          <X size={15} />
        </button>
      )}
      {show && (
        <Modal title={file.name} close={() => view(false)} wide>
          <img src={url} className="full-image" alt={file.name} />
        </Modal>
      )}
    </div>
  );
}
export function FilePicker({ onPick }: { onPick: (files: File[]) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        hidden
        multiple
        ref={ref}
        type="file"
        onChange={(e) => {
          const selected = Array.from(e.target.files || []);
          e.target.value = "";
          if (selected.length) onPick(selected);
        }}
      />
      <button
        className="icon"
        title={t("添加附件")}
        onClick={() => ref.current?.click()}
      >
        <Paperclip size={17} />
      </button>
    </>
  );
}
export function Files({
  files,
  onRemove,
  children,
}: {
  files: Attachment[];
  onRemove?: (file: Attachment) => void;
  children?: ReactNode;
}) {
  return (
    <div className="files">
      {files.map((f) => (
        <FileCard
          key={f.id}
          file={f}
          remove={onRemove ? () => onRemove(f) : undefined}
        />
      ))}
      {children}
    </div>
  );
}
export function Modal({
  title,
  action,
  close,
  children,
  wide = false,
  busy = false,
}: {
  title: string;
  action?: ReactNode;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
  busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // Close before removal so the browser can return focus to the opener.
  useLayoutEffect(() => {
    const d = ref.current!;
    d.showModal();
    d.querySelector<HTMLInputElement>("[data-focus]")?.focus();
    return () => d.close();
  }, []);
  return (
    <dialog
      aria-label={title}
      className={wide ? "wide" : ""}
      aria-busy={busy}
      ref={ref}
      onCancel={(e) => {
        e.stopPropagation();
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="modal-body">
        <div className="modal-head">
          <h2>{title}</h2>
          {action}
          <button
            title={t("关闭")}
            className="icon"
            disabled={busy}
            onClick={close}
          >
            <X size={19} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
