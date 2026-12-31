import ReactMarkdown, { type Components } from "react-markdown";
import gfm from "remark-gfm";
// Nothing is fetched and nothing leaves the page.
export const inert: Components = {
  img: ({ alt }) => <span>{alt}</span>,
  a: ({ children, href }) => (
    <span className="md-link" title={href}>
      {children}
    </span>
  ),
};
export default function Markdown({ body }: { body: string }) {
  return (
    <ReactMarkdown remarkPlugins={[gfm]} skipHtml components={inert}>
      {body}
    </ReactMarkdown>
  );
}
