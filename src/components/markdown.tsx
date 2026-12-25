import type { ReactNode } from "react";
import { CopyButton } from "@/components/design-system";

/**
 * Renders the Markdown that models actually produce: fenced code, headings,
 * lists, tables, quotes, bold, italics, inline code and links. Builds React
 * nodes only, so model output can never inject HTML.
 */
export function Markdown({ text }: { text: string }) {
  return <div className="space-y-3 break-words">{blocks(text)}</div>;
}

const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|(?<![*\w])\*[^*\s][^*\n]*\*(?!\w)|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g;

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, index) => {
    if (index % 2 === 0) return part;
    if (part.startsWith("`")) {
      return (
        <code key={index} className="rounded bg-sunken px-1 py-0.5 font-mono text-[0.9em]">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("**")) return <strong key={index}>{inline(part.slice(2, -2))}</strong>;
    if (part.startsWith("*")) return <em key={index}>{part.slice(1, -1)}</em>;
    const split = part.lastIndexOf("](");
    return (
      <a
        key={index}
        href={part.slice(split + 2, -1)}
        target="_blank"
        rel="noreferrer noopener"
        className="text-signal-ink underline underline-offset-2"
      >
        {part.slice(1, split)}
      </a>
    );
  });
}

const BULLET = /^\s*[-*+]\s+/;
const NUMBER = /^\s*\d+[.)]\s+/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/;
const special = (line: string) =>
  !line.trim() || [BULLET, NUMBER, HEADING, FENCE, /^\s*[>|]/].some((rule) => rule.test(line));
const cells = (row: string) =>
  row.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());

function blocks(text: string): ReactNode[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let at = 0;
  const takeWhile = (test: (line: string) => boolean) => {
    const from = at;
    while (at < lines.length && test(lines[at])) at++;
    return lines.slice(from, at);
  };

  while (at < lines.length) {
    const line = lines[at];
    const key = at;
    const fence = line.match(FENCE);
    const heading = line.match(HEADING);
    if (!line.trim()) {
      at++;
    } else if (fence) {
      at++;
      const code = takeWhile((next) => !next.trim().startsWith(fence[1])).join("\n");
      at++;
      out.push(<CodeBlock key={key} code={code} language={fence[2]} />);
    } else if (heading) {
      at++;
      out.push(
        <h3 key={key} className="pt-2 text-base font-semibold">
          {inline(heading[2])}
        </h3>,
      );
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      at++;
      out.push(<hr key={key} className="border-line" />);
    } else if (BULLET.test(line) || NUMBER.test(line)) {
      const rule = BULLET.test(line) ? BULLET : NUMBER;
      const start = Number(line.trim().match(/^\d+/)?.[0] ?? 1);
      const items = takeWhile((next) => rule.test(next) || (/^\s{2,}\S/.test(next) && !FENCE.test(next)));
      const merged = items.reduce<string[]>((list, item) => {
        if (rule.test(item)) list.push(item.replace(rule, ""));
        else list[list.length - 1] += `\n${item.trim()}`;
        return list;
      }, []);
      const children = merged.map((item, index) => (
        <li key={index} className="whitespace-pre-line pl-1">
          {inline(item)}
        </li>
      ));
      out.push(
        rule === BULLET ? (
          <ul key={key} className="list-disc space-y-1 pl-5">{children}</ul>
        ) : (
          <ol key={key} start={start} className="list-decimal space-y-1 pl-6">{children}</ol>
        ),
      );
    } else if (/^\s*\|/.test(line) && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[at + 1] ?? "")) {
      const [head, , ...rows] = takeWhile((next) => /^\s*\|/.test(next));
      out.push(
        <div key={key} className="overflow-x-auto">
          <table className="text-[13px]">
            <thead>
              <tr>
                {cells(head).map((cell, index) => (
                  <th key={index} className="border-b border-line-strong py-1.5 pr-5 text-left font-medium">
                    {inline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index}>
                  {cells(row).map((cell, column) => (
                    <td key={column} className="border-b border-line py-1.5 pr-5 align-top">
                      {inline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
    } else if (/^\s*>/.test(line)) {
      const quote = takeWhile((next) => /^\s*>/.test(next)).map((next) => next.replace(/^\s*>\s?/, ""));
      out.push(
        <blockquote key={key} className="whitespace-pre-line border-l-2 border-line-strong pl-4 text-ink-muted">
          {inline(quote.join("\n"))}
        </blockquote>,
      );
    } else {
      at++;
      const paragraph = [line, ...takeWhile((next) => !special(next))].join("\n");
      out.push(
        <p key={key} className="whitespace-pre-line">
          {inline(paragraph)}
        </p>,
      );
    }
  }
  return out;
}

export function CodeBlock({ code, language }: { code: string; language?: string }) {
  return (
    <div className="overflow-hidden rounded-md border border-line bg-sunken">
      <div className="flex items-center justify-between py-1 pr-1 pl-4 text-xs text-ink-faint">
        <span>{language || "Text"}</span>
        <CopyButton text={code} />
      </div>
      <pre tabIndex={0} className="overflow-x-auto px-4 pb-4 font-mono text-[13px] leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}
