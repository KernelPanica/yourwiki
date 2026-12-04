import { AppShell, Banner, Button, Card, ListPage } from "@yourworkspace/ui";
import "@yourworkspace/tokens/styles.css";
import "@yourworkspace/ui/styles.css";

interface Entry { id: string; title: string }

export function DocumentsPage({ entries, error, reload }: {
  entries: Entry[];
  error?: string;
  reload: () => void;
}) {
  return (
    <AppShell productName="Wiki" navigation={[{ id: "documents", label: "Документы", href: "/documents", active: true }]}>
      <ListPage title="Документы">
        {error ? (
          <Banner tone="error" title="Не удалось загрузить список" description={error}
            actions={<Button onClick={reload}>Повторить</Button>} />
        ) : entries.map(entry => <Card key={entry.id} title={entry.title} />)}
      </ListPage>
    </AppShell>
  );
}
