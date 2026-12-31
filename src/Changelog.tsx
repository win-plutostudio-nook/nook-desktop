import { Modal } from "./Content";
import { current, pick } from "./i18n";
// The website reads the same file, so both always tell the same story.
import releases from "./changelog.json";
import "./changelog.css";

export function Changelog({ close }: { close: () => void }) {
  return (
    <Modal title={pick("更新日志", "What's new")} close={close}>
      <div className="changelog" tabIndex={0}>
        {releases.map((release, i) => {
          const { summary, items } = release[current()];
          return (
            <details key={release.version} open={!i}>
              <summary>
                <strong>{release.version}</strong>
                <span>{summary}</span>
                <time dateTime={release.date}>{release.date}</time>
              </summary>
              {items.length > 0 && (
                <ul>
                  {items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
            </details>
          );
        })}
      </div>
    </Modal>
  );
}
