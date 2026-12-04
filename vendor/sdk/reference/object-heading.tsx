import { Button, ObjectHeader } from "@yourworkspace/ui";
import "@yourworkspace/tokens/styles.css";
import "@yourworkspace/ui/styles.css";

export function DocumentHeading({ name, folder, onEdit }: {
  name: string;
  folder: string;
  onEdit?: () => void;
}) {
  return <ObjectHeader title={name} metadata={folder}
    actions={onEdit && <Button onClick={onEdit}>Редактировать</Button>} />;
}
