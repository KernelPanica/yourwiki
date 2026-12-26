import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { metadataBatches } from "./pin-metadata.ts";
import { subscribeChanges } from "./live-updates.ts";
import { subscribeRecentActivity } from "./recent-activity.ts";
import { onSessionBlocked, sessionSnapshot } from "./session-fence.ts";
import UiIcon from "./UiIcon.tsx";
import { fileIcon } from "./file-icons.ts";

type Metadata = { id: string; title: string; format: string };
const eventName = "yourwiki:pins";
export function pinKey(userId: string) {
  return "yourwiki.personal-pins." + encodeURIComponent(userId);
}
export function readPins(userId: string): string[] {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(pinKey(userId)) ?? "[]",
    );
    return Array.isArray(value)
      ? [
          ...new Set(
            value.filter(
              (id): id is string =>
                typeof id === "string" && id.length > 0 && id.length <= 128,
            ),
          ),
        ].slice(0, 200)
      : [];
  } catch {
    return [];
  }
}
function documentId(path: string) {
  try {
    return path.startsWith("/documents/")
      ? decodeURIComponent(path.slice(11))
      : "";
  } catch {
    return "";
  }
}

export default function WikiNavigation({
  userId,
  path,
  onNavigate,
}: {
  userId: string;
  path: string;
  onNavigate: () => void;
}) {
  const ru = document.documentElement.lang === "ru";
  const [stored, setStored] = useState(() => ({
    userId,
    ids: readPins(userId),
  }));
  const ids = stored.userId === userId ? stored.ids : readPins(userId);
  const signature = JSON.stringify(ids);
  const currentId = documentId(path);
  const [epoch, setEpoch] = useState(0);
  const [metadata, setMetadata] = useState<{
    userId: string;
    items: Metadata[];
  }>({ userId, items: [] });
  const [recent, setRecent] = useState<{ userId: string; items: Metadata[] }>({
    userId,
    items: [],
  });

  useEffect(() => {
    const update = () => {
      const next = readPins(userId);
      setStored((old) =>
        old.userId === userId &&
        JSON.stringify(old.ids) === JSON.stringify(next)
          ? old
          : { userId, ids: next },
      );
    };
    const storage = (event: StorageEvent) => {
      if (event.key === pinKey(userId) || event.key === null) update();
    };
    const local = (event: Event) => {
      if ((event as CustomEvent<string>).detail === userId) update();
    };
    update();
    window.addEventListener(eventName, local);
    window.addEventListener("storage", storage);
    return () => {
      window.removeEventListener(eventName, local);
      window.removeEventListener("storage", storage);
    };
  }, [userId]);

  useEffect(() => {
    const controller = new AbortController();
    const generation = sessionSnapshot().generation;
    const requested = [
      ...new Set([
        ...(JSON.parse(signature) as string[]),
        ...(currentId ? [currentId] : []),
      ]),
    ];
    // Bound both ID count and encoded URL length, including the current document.
    const batches = metadataBatches(requested);
    const blocked = onSessionBlocked(() => {
      controller.abort();
      setMetadata({ userId, items: [] });
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!sessionSnapshot().blocked) {
      // Coalesce same-tick invalidations and avoid requests from discarded mounts.
      timer = setTimeout(() => {
        void (async () => {
          const items: Metadata[] = [];
          for (const batch of batches) {
            if (!batch.length) continue;
            const page = await api<{ items: Metadata[] }>(
              "/api/document-metadata?ids=" +
                encodeURIComponent(JSON.stringify(batch)),
              { signal: controller.signal },
            );
            items.push(...page.items);
          }
          if (
            !controller.signal.aborted &&
            sessionSnapshot().generation === generation
          )
            setMetadata({ userId, items });
        })().catch(() => {
          if (!controller.signal.aborted) setMetadata({ userId, items: [] });
        });
      }, 50);
    }
    const changes = subscribeChanges((event) => {
      if (
        event.type === "all" ||
        event.documentIds.some((id) => requested.includes(id))
      )
        setEpoch((value) => value + 1);
    });
    return () => {
      clearTimeout(timer);
      controller.abort();
      blocked();
      changes();
    };
  }, [userId, signature, currentId, epoch]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void api<{ items: Metadata[] }>("/api/recent", {
          signal: controller.signal,
        })
          .then((page) => {
            if (!controller.signal.aborted)
              setRecent({ userId, items: page.items });
          })
          .catch(() => {});
      }, 50);
    };
    if (!sessionSnapshot().blocked) load();
    const unsubscribe = subscribeRecentActivity(load);
    const changes = subscribeChanges(load);
    const blocked = onSessionBlocked(() => {
      clearTimeout(timer);
      controller.abort();
      setRecent({ userId, items: [] });
    });
    return () => {
      clearTimeout(timer);
      controller.abort();
      unsubscribe();
      changes();
      blocked();
    };
  }, [userId]);

  const available =
    metadata.userId === userId && !sessionSnapshot().blocked
      ? metadata.items
      : [];
  const pins = ids.flatMap(
    (id) => available.find((doc) => doc.id === id) ?? [],
  );
  const current = available.find((doc) => doc.id === currentId);
  function pin() {
    if (!current) return;
    const next = ids.includes(current.id)
      ? ids.filter((id) => id !== current.id)
      : [...ids, current.id].slice(-200);
    setStored({ userId, ids: next });
    try {
      localStorage.setItem(pinKey(userId), JSON.stringify(next));
    } catch {}
    window.dispatchEvent(new CustomEvent(eventName, { detail: userId }));
  }
  function navigate(href: string) {
    if (location.pathname !== href)
      window.dispatchEvent(
        new CustomEvent("yourwiki:navigate", { detail: href }),
      );
    onNavigate();
  }
  function link(doc: Metadata) {
    const href = "/documents/" + encodeURIComponent(doc.id);
    return (
      <a
        key={doc.id}
        href={href}
        aria-current={path === href ? "page" : undefined}
        onClick={(event) => {
          if (
            event.button ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.altKey
          )
            return;
          event.preventDefault();
          navigate(href);
        }}
      >
        <UiIcon name={fileIcon(doc.format, doc.title)} />
        <span>{doc.title}</span>
      </a>
    );
  }
  return (
    <div className="wiki-navigation">
      {current && (
        <button
          className="wiki-pin"
          type="button"
          aria-pressed={ids.includes(current.id)}
          onClick={pin}
        >
          <UiIcon name="plus" />
          {ids.includes(current.id)
            ? ru
              ? "Открепить у себя"
              : "Unpin for me"
            : ru
              ? "Закрепить у себя"
              : "Pin for me"}
        </button>
      )}
      <section className="wiki-pinned">
        <h2>{ru ? "Закреплённые" : "Pinned"}</h2>
        <div className="wiki-nav-scroll">
          {pins.map(link)}
          {!pins.length && (
            <p>
              {ru
                ? "Закрепите нужные документы у себя."
                : "Pin documents for quick access."}
            </p>
          )}
        </div>
      </section>
      <section className="wiki-recent">
        <h2>
          {ru ? "Недавние" : "Recent"}
          <a
            href="/recent"
            onClick={(event) => {
              if (
                event.button ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              event.preventDefault();
              navigate("/recent");
            }}
          >
            {ru ? "Все" : "All"}
          </a>
        </h2>
        <div
          className="wiki-nav-scroll"
          tabIndex={0}
          aria-label={ru ? "Недавние документы" : "Recent documents"}
        >
          {recent.userId === userId &&
            !sessionSnapshot().blocked &&
            recent.items.map(link)}
          {!recent.items.length && (
            <p>
              {ru
                ? "Здесь будут открытые документы."
                : "Opened documents appear here."}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
