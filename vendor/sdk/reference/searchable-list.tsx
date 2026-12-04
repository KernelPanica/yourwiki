import { useState } from "react";
import {
  CollectionView,
  Select,
  Pagination,
  usePagination,
} from "@yourworkspace/ui";
import "@yourworkspace/ui/styles.css";

const entries = [
  { id: "one", title: "Planning", kind: "document" },
  { id: "two", title: "Roadmap", kind: "board" },
];
/** Runnable controlled filtering example. Replace load with an authorized product API. */
export function SearchableList() {
  const [query, setQuery] = useState(""),
    [kind, setKind] = useState(""),
    [pageSize, setPageSize] = useState(1),
    [status, setStatus] = useState<"ready" | "loading" | "error">("ready");
  const rows = entries.filter(
    (entry) =>
      entry.title
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()) &&
      (!kind || entry.kind === kind),
  );
  const paging = usePagination({ items: rows, pageSize });
  return (
    <CollectionView
      label="Workspace records"
      search={{ label: "Search records", value: query, onChange: setQuery }}
      filters={
        <>
          <Select
            label="Kind"
            value={kind}
            onChange={(event) => setKind(event.target.value)}
          >
            <option value="">All</option>
            <option value="document">Documents</option>
            <option value="board">Boards</option>
          </Select>
          <Select
            label="Page size"
            value={String(pageSize)}
            onChange={(event) => setPageSize(Number(event.target.value))}
          >
            <option value="1">1 per page</option>
            <option value="2">2 per page</option>
          </Select>
        </>
      }
      actions={
        <>
          <button onClick={() => setStatus("loading")}>Show loading</button>
          <button onClick={() => setStatus("error")}>Show error</button>
          <button onClick={() => setStatus("ready")}>Show records</button>
        </>
      }
      state={
        status === "loading"
          ? { kind: "loading", title: "Loading records…" }
          : status === "error"
            ? {
                kind: "error",
                title: "Unable to load records",
                description: "Retry the request.",
              }
            : !rows.length
              ? {
                  kind: "empty",
                  title: "No matching records",
                  description: "Change the search or kind filter.",
                }
              : undefined
      }
      onRetry={() => setStatus("ready")}
      retryLabel="Retry"
      summary={`${rows.length} records`}
    >
      <ul>
        {paging.pageItems.map((entry) => (
          <li key={entry.id}>
            {entry.title} · {entry.kind}
          </li>
        ))}
      </ul>
      <Pagination
        page={paging.page}
        pageSize={paging.pageSize}
        total={rows.length}
        onPageChange={paging.setPage}
        label="Record pages"
        previousLabel="Previous"
        nextLabel="Next"
        pageLabel={(page, count) => `Page ${page} of ${count}`}
      />
    </CollectionView>
  );
}
