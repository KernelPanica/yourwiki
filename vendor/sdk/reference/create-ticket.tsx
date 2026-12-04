import { useState } from "react";
import {
  Button,
  CreateRecordForm,
  OptionPicker,
  useRecordSubmission,
  type PickerOption,
} from "@yourworkspace/ui";
import "@yourworkspace/tokens/styles.css";
import "@yourworkspace/ui/styles.css";

// Product-supplied icons appear identically in the field and the expanded menu.
export const sampleTicketTypes: PickerOption[] = [
  { value: "task", label: "Задача", icon: <span>☑</span> },
  { value: "bug", label: "Баг", icon: <span>!</span> },
];

interface Draft {
  title: string;
  typeId: string;
  spaceId: string;
}

export function CreateTicket({
  types,
  spaces,
  create,
  onCreated,
}: {
  types: PickerOption[];
  spaces: PickerOption[];
  create: (draft: Draft, context: { signal: AbortSignal }) => Promise<string>;
  onCreated: (id: string) => void | Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [typeId, setType] = useState(types.find((option) => !option.disabled)?.value ?? "");
  const [spaceId, setSpace] = useState(spaces.find((option) => !option.disabled)?.value ?? "");
  const ready = Boolean(
    title.trim() &&
      types.some((option) => option.value === typeId && !option.disabled) &&
      spaces.some((option) => option.value === spaceId && !option.disabled),
  );
  const submission = useRecordSubmission({
    draft: { title: title.trim(), typeId, spaceId },
    validate: () => (ready ? null : "Введите название, выберите тип и пространство."),
    create,
    onSuccess: onCreated,
    errorMessage: () => "Не удалось создать тикет. Попробуйте ещё раз.",
  });
  const complete = submission.status === "success";
  return (
    <>
      <CreateRecordForm
        label="Создать тикет"
        onSubmit={(event) => void submission.submit(event)}
        pending={submission.pending}
        error={submission.error}
        onDismissError={submission.dismissError}
        dismissErrorLabel="Закрыть сообщение"
        titleField={{ label: "Название", value: title, onChange: setTitle, required: true }}
        selectors={
          <>
            <OptionPicker label="Тип" options={types} value={typeId} onChange={setType} />
            <OptionPicker label="Пространство" options={spaces} value={spaceId} onChange={setSpace} />
          </>
        }
        actions={
          <Button type="submit" loading={submission.pending} disabled={!ready || complete}>
            Создать
          </Button>
        }
      />
      {complete ? <p role="status">Тикет создан: {submission.result}</p> : null}
      {submission.completionError ? (
        <p role="alert">Тикет создан, но не удалось обновить страницу. Откройте его по ключу выше.</p>
      ) : null}
    </>
  );
}
