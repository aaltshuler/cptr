import { Icon, LaunchProps, List, showToast, Toast } from "@raycast/api";
import {
  useCachedPromise,
  useFrecencySorting,
  usePromise,
} from "@raycast/utils";
import { useEffect, useMemo, useState } from "react";
import {
  CaptureListItem,
  NO_CAPTURES_HINT,
  tagsInUse,
} from "./lib/capture-item";
import {
  BundleEntry,
  searchDetail,
  scanSearchRows,
  searchBundles,
} from "./lib/scan";
import { store } from "./lib/support";

export default function Command(props: LaunchProps) {
  const root = store().root;
  // A folder switch must drop even the last debounced results, selection
  // and actions before the new archive finishes loading.
  return (
    <ArchiveSearch
      key={root}
      root={root}
      initialQuery={props.fallbackText ?? ""}
    />
  );
}

function ArchiveSearch({
  root,
  initialQuery,
}: {
  root: string;
  initialQuery: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<BundleEntry[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [selectedID, setSelectedID] = useState<string | null>(null);
  const { data, isLoading, revalidate } = useCachedPromise(scanSearchRows, [
    root,
  ]);
  const trimmed = query.trim();
  const knownTags = useMemo(() => tagsInUse(data ?? []), [data]);

  useEffect(() => {
    const entries = data ?? [];
    if (!trimmed) {
      setResults(entries);
      setIsSearching(false);
      return;
    }

    const controller = new AbortController();
    setIsSearching(true);
    const timer = setTimeout(() => {
      void searchBundles(entries, trimmed, controller.signal)
        .then((matches) => {
          if (!controller.signal.aborted) setResults(matches);
        })
        .catch(async (err) => {
          if (!controller.signal.aborted) {
            await showToast({
              style: Toast.Style.Failure,
              title: "Search failed",
              message: err instanceof Error ? err.message : String(err),
            });
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setIsSearching(false);
        });
    }, 120);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [data, trimmed]);

  // Matches are ranked by use; browsing with no query stays newest-first.
  // (A copy: the hook sorts the array it's given in place.)
  const matches = useMemo(
    () => (trimmed ? [...results] : []),
    [results, trimmed],
  );
  const { data: ranked, visitItem } = useFrecencySorting(matches, {
    namespace: `search:${root}`,
    key: (entry) => entry.meta.id,
  });
  const shown = trimmed ? ranked : results;

  const selected = shown.find((e) => e.meta.id === selectedID) ?? shown[0];
  const { data: detail } = usePromise(searchDetail, [selected, trimmed]);
  const current =
    detail && detail.dir === selected?.dir && detail.query === trimmed
      ? detail
      : undefined;

  return (
    <List
      isLoading={isLoading || isSearching}
      searchText={query}
      onSearchTextChange={setQuery}
      onSelectionChange={setSelectedID}
      filtering={false}
      searchBarPlaceholder="Search text, URL… or kind:pdf app:chrome tag:name"
      isShowingDetail
    >
      <List.EmptyView
        icon={Icon.MagnifyingGlass}
        title={query ? "No matching captures" : "No captures yet"}
        description={
          query
            ? "Try fewer terms. Words match text, title and URL; kind:, app: and tag: narrow"
            : NO_CAPTURES_HINT
        }
      />
      {shown.map((e) => (
        <CaptureListItem
          key={e.meta.id}
          entry={current && e === selected ? { ...e, ...current.preview } : e}
          snippet={e === selected ? current?.snippet : undefined}
          knownTags={knownTags}
          onUse={() => void visitItem(e)}
          onChanged={revalidate}
        />
      ))}
    </List>
  );
}
