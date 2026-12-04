// Data table: hairline rows on the raised paper, 14px text, tabular numbers, numeric cells right-aligned.
// Wrap in <TableFrame> so a wide table scrolls inside itself instead of the page.
import type { HTMLAttributes, ReactNode, TdHTMLAttributes, ThHTMLAttributes } from "react";

export function TableFrame({ children, label, className = "" }: { children: ReactNode; label?: string; className?: string }) {
  return (
    <div role={label ? "region" : undefined} aria-label={label} tabIndex={label ? 0 : undefined} className={`overflow-x-auto rounded-lg border border-line bg-paper-raised focus-ring ${className}`}>
      {children}
    </div>
  );
}

export function Table({ className = "", ...rest }: HTMLAttributes<HTMLTableElement>) {
  return <table className={`w-full border-collapse text-left text-small text-ink tnum ${className}`} {...rest} />;
}

export function THead(props: HTMLAttributes<HTMLTableSectionElement>) {
  return <thead {...props} />;
}

export function TBody({ className = "", ...rest }: HTMLAttributes<HTMLTableSectionElement>) {
  return <tbody className={`divide-y divide-line ${className}`} {...rest} />;
}

export function Tr({ className = "", ...rest }: HTMLAttributes<HTMLTableRowElement>) {
  return <tr className={`transition-colors duration-150 ease-brand ${className}`} {...rest} />;
}

export function Th({ numeric, className = "", ...rest }: ThHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean }) {
  return (
    <th
      scope="col"
      className={`border-b border-line px-4 py-3 text-caption font-semibold text-ink-soft ${numeric ? "text-right" : ""} ${className}`}
      {...rest}
    />
  );
}

export function Td({ numeric, className = "", ...rest }: TdHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean }) {
  return <td className={`px-4 py-3.5 align-middle ${numeric ? "text-right" : ""} ${className}`} {...rest} />;
}
