import type { ReactNode, TdHTMLAttributes, ThHTMLAttributes } from "react";
import { createContext, useContext } from "react";

export interface TableProps {
  children: ReactNode;
  /** Zebra rows with `neutral-100` per Flora tables. */
  zebra?: boolean;
  className?: string;
  ariaLabel: string;
}

interface TableContextValue {
  zebra: boolean;
}

const TableContext = createContext<TableContextValue>({ zebra: false });

export function Table({
  children,
  zebra = false,
  className = "",
  ariaLabel,
}: TableProps) {
  return (
    <div className="relative w-full overflow-x-auto">
      <table
        aria-label={ariaLabel}
        className={`w-full border-collapse text-body2 text-ink-800 ${className}`}
      >
        <TableContext.Provider value={{ zebra }}>
          {children}
        </TableContext.Provider>
      </table>
    </div>
  );
}

export function THead({ children }: { children: ReactNode }) {
  return (
    <thead className="sticky top-0 z-10 bg-[rgb(var(--flora-ink-100-rgb)/0.85)] text-start backdrop-blur-sm">
      {children}
    </thead>
  );
}

export function TH({
  children,
  className = "",
  ...rest
}: ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      scope="col"
      className={`whitespace-nowrap border-b border-ink-200 px-4 py-2.5 text-start text-caption font-semibold text-ink-600 first:ps-5 last:pe-5 ${className}`}
      {...rest}
    >
      {children}
    </th>
  );
}

export function TR({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  const { zebra } = useContext(TableContext);
  return (
    <tr
      className={`${zebra ? "even:bg-ink-100/35" : ""} border-b border-ink-200/80 transition-colors duration-150 last:border-b-0 hover:bg-primary-lightest/40 ${className}`}
    >
      {children}
    </tr>
  );
}

export function TD({
  children,
  className = "",
  ...rest
}: TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td className={`px-4 py-3 align-middle first:ps-5 last:pe-5 ${className}`} {...rest}>
      {children}
    </td>
  );
}
