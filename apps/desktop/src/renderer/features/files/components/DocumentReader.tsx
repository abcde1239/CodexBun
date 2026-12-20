import { messages } from "../locale";
import { PdfPage, WordPage } from "./DocumentPages";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import {
  documentSpreadsheetLimits,
  type DocumentPage,
  type DocumentRange,
  type HistoricalDocument,
} from "@shared/workspace/projectFiles";
import { localizedFileReadError } from "../readErrors";
import "./document-reader.css";

const spreadsheetSize = {
  rowCount: documentSpreadsheetLimits.defaultRowCount,
  columnCount: documentSpreadsheetLimits.defaultColumnCount,
};

export function initialDocumentRange(name: string): DocumentRange | undefined {
  const kind = name.split(".").at(-1)?.toLowerCase();
  if (kind === "xlsx" && name.includes("."))
    return { kind, sheet: 1, firstRow: 1, firstColumn: 1, ...spreadsheetSize };
  if ((kind === "pdf" || kind === "docx" || kind === "pptx") && name.includes(".")) {
    return { kind, page: 1 };
  }
}

function messageFrom(error: unknown) {
  return localizedFileReadError(error) ?? messages.documentReadFailed;
}

function columnName(column: number) {
  let name = "";
  while (column > 0) {
    column--;
    name = String.fromCharCode(65 + (column % 26)) + name;
    column = Math.floor(column / 26);
  }
  return name;
}

function RangeButton({
  label,
  disabled,
  action,
}: {
  label: string;
  disabled: boolean;
  action: () => void;
}) {
  return (
    <button type="button" aria-disabled={disabled} onClick={disabled ? undefined : action}>
      {label}
    </button>
  );
}

function RangeControls({
  page,
  busy,
  onChange,
}: {
  page: DocumentPage;
  busy: boolean;
  onChange: (range: DocumentRange) => void;
}) {
  if (page.kind !== "xlsx") {
    const pagination = messages.pagination[page.kind];
    return (
      <div
        className="document-reader-controls"
        role="group"
        aria-label={messages.documentPagination}
      >
        <RangeButton
          label={pagination.previous}
          disabled={busy || page.page <= 1}
          action={() => onChange({ kind: page.kind, page: page.page - 1 })}
        />
        <span role="status">
          {pagination.status(page.page, page.pageCount)}
          {page.kind === "docx" ? messages.sectionNote : ""}
        </span>
        <RangeButton
          label={pagination.next}
          disabled={busy || page.page >= page.pageCount}
          action={() => onChange({ kind: page.kind, page: page.page + 1 })}
        />
      </div>
    );
  }
  return <SpreadsheetControls page={page} busy={busy} onChange={onChange} />;
}

function SpreadsheetControls({
  page,
  busy,
  onChange,
}: {
  page: Extract<DocumentPage, { kind: "xlsx" }>;
  busy: boolean;
  onChange: (range: DocumentRange) => void;
}) {
  const [cell, setCell] = useState("");
  const [invalid, setInvalid] = useState(false);
  const { sheet, firstRow, firstColumn, hasMoreRows, hasMoreColumns } = page;
  const move = (row: number, column: number, nextSheet = sheet) =>
    onChange({
      kind: "xlsx",
      sheet: nextSheet,
      firstRow: row,
      firstColumn: column,
      ...spreadsheetSize,
    });
  const from = `${columnName(firstColumn)}${firstRow}`;
  const to = `${columnName(firstColumn + Math.max(0, page.columnCount - 1))}${firstRow + Math.max(0, page.rowCount - 1)}`;
  function jump() {
    if (busy) return;
    const match = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/.exec(cell.trim().toUpperCase());
    if (!match) {
      setInvalid(true);
      return;
    }
    const row = Number(match[2]);
    let column = 0;
    for (const letter of match[1]!) column = column * 26 + letter.charCodeAt(0) - 64;
    if (row > documentSpreadsheetLimits.maxRow || column > documentSpreadsheetLimits.maxColumn) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    move(row, column);
  }
  return (
    <div className="document-reader-controls" role="group" aria-label={messages.worksheetRange}>
      <label>
        {messages.worksheet}
        <select
          value={sheet}
          aria-disabled={busy}
          onChange={(event) => {
            const next = Number(event.currentTarget.value);
            if (!busy && next !== sheet) move(1, 1, next);
          }}
        >
          {page.sheetNames.map((name, index) => (
            <option value={index + 1} key={index}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <span role="status" aria-label={messages.cellRange}>
        {from}:{to}
      </span>
      <div className="document-reader-controls" role="group" aria-label={messages.jumpToCell}>
        <label>
          {messages.startCell}
          <input
            value={cell}
            placeholder={from}
            maxLength={10}
            spellCheck={false}
            readOnly={busy}
            aria-invalid={invalid}
            onChange={(event) => {
              setCell(event.currentTarget.value);
              setInvalid(false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                jump();
              }
            }}
          />
        </label>
        <RangeButton label={messages.go} disabled={busy || !cell.trim()} action={jump} />
        {invalid && <span role="alert">{messages.invalidCell}</span>}
      </div>
      <div className="document-reader-controls" role="group" aria-label={messages.moveCellRange}>
        <RangeButton
          label={messages.up}
          disabled={busy || firstRow === 1}
          action={() => move(Math.max(1, firstRow - spreadsheetSize.rowCount), firstColumn)}
        />
        <RangeButton
          label={messages.down}
          disabled={busy || !hasMoreRows}
          action={() => move(firstRow + page.rowCount, firstColumn)}
        />
        <RangeButton
          label={messages.left}
          disabled={busy || firstColumn === 1}
          action={() => move(firstRow, Math.max(1, firstColumn - spreadsheetSize.columnCount))}
        />
        <RangeButton
          label={messages.right}
          disabled={busy || !hasMoreColumns}
          action={() => move(firstRow, firstColumn + page.columnCount)}
        />
      </div>
    </div>
  );
}

function SpreadsheetGrid({
  page: { firstRow, firstColumn, rowCount, columnCount, cells },
}: {
  page: Extract<DocumentPage, { kind: "xlsx" }>;
}) {
  const rows = Array.from({ length: rowCount }, (_, index) => firstRow + index);
  const columns = Array.from({ length: columnCount }, (_, index) => firstColumn + index);
  const values = new Map(cells?.map(({ row, column, text }) => [`${row}:${column}`, text]));
  return (
    <table className="document-reader-grid" aria-label={messages.worksheetData}>
      <thead>
        <tr>
          <th scope="col" aria-label={messages.rowNumber}>
            #
          </th>
          {columns.map((column) => (
            <th scope="col" key={column}>
              {columnName(column)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row}>
            <th scope="row">{row}</th>
            {columns.map((column) => (
              <td key={column}>{values.get(`${row}:${column}`)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// The entry points key this reader to the file or to the full historical identity.
export function DocumentReader({
  initialRange,
  read,
  onInitialRead,
}: {
  initialRange: DocumentRange;
  read: (range: DocumentRange) => Promise<HistoricalDocument>;
  onInitialRead?: (available: boolean) => void;
}) {
  const [request, setRequest] = useState(() => ({ range: initialRange, initial: true }));
  const [settled, setSettled] = useState<{
    request: typeof request;
    value?: HistoricalDocument;
    message?: string;
  }>();
  const [lastValue, setLastValue] = useState<HistoricalDocument>();
  const reported = useRef(false);
  const content = useRef<HTMLElement>(null);
  function setContent(element: HTMLElement | null) {
    content.current = element;
  }
  const current = settled?.request === request ? settled : undefined;
  const busy = !current;
  const text = lastValue?.text;
  const page = lastValue?.documentPage;
  const spreadsheet = lastValue?.documentPage?.kind === "xlsx" ? lastValue.documentPage : undefined;
  useEffect(() => {
    let live = true;
    const range = request.range;
    void read(range.kind === "pdf" ? { ...range, visual: true } : range).then(
      (value) => {
        if (!live) return;
        setLastValue(value);
        setSettled({ request, value });
      },
      (error: unknown) => {
        if (live) setSettled({ request, message: messageFrom(error) });
      },
    );
    return () => {
      live = false;
    };
  }, [read, request]);
  useLayoutEffect(() => {
    if (!current?.request.initial || reported.current) return;
    reported.current = true;
    onInitialRead?.(Boolean(current.value));
  }, [current, onInitialRead]);
  useLayoutEffect(() => {
    if (content.current) {
      content.current.scrollTop = 0;
      content.current.scrollLeft = 0;
    }
  }, [lastValue]);
  function requestRange(range: DocumentRange) {
    setRequest((previous) => (previous === request ? { range, initial: false } : previous));
  }
  return (
    <div className="document-reader">
      {lastValue?.documentPage && (
        <RangeControls page={lastValue.documentPage} busy={busy} onChange={requestRange} />
      )}
      {busy && (
        <div role="status">
          {lastValue ? (
            messages.loadingRange
          ) : (
            <LoadingSkeleton scene="document" label={messages.loadingDocument} />
          )}
        </div>
      )}
      {current?.message && <p role="alert">{current.message}</p>}
      {lastValue?.documentPage?.truncated && (
        <p className="document-reader-note">{messages.partialRange}</p>
      )}
      {page && page.kind !== "xlsx" && (page.pdfBase64 || page.blocks) ? (
        <div
          ref={setContent}
          className="document-reader-content document-paper-stage"
          role="region"
          tabIndex={0}
          aria-label={messages.documentContent}
          aria-busy={busy}
        >
          {page.pdfBase64 ? (
            <PdfPage
              key={page.page}
              source={page.pdfBase64}
              page={page.page}
              fallback={text ?? ""}
            />
          ) : (
            <WordPage blocks={page.blocks ?? []} text={text ?? ""} />
          )}
        </div>
      ) : spreadsheet?.cells ? (
        <div
          ref={setContent}
          className="document-reader-content"
          role="region"
          tabIndex={0}
          aria-label={messages.documentContent}
          aria-busy={busy}
        >
          <SpreadsheetGrid page={spreadsheet} />
        </div>
      ) : text !== undefined ? (
        <pre
          ref={setContent}
          className="document-reader-content"
          data-spreadsheet={Boolean(spreadsheet) || undefined}
          tabIndex={0}
          aria-label={messages.documentContent}
          aria-busy={busy}
        >
          {text || messages.noRangeText}
        </pre>
      ) : null}
    </div>
  );
}
