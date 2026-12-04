import { useRef, useState } from "react";
import { Button, ConfirmAction } from "@yourworkspace/ui";

/** A retryable example. Real callers supply their authorized API mutation instead. */
export function ConfirmActionExample() {
  const [open, setOpen] = useState(false),
    [pending, setPending] = useState(false),
    [attempts, setAttempts] = useState(0),
    [removed, setRemoved] = useState(false);
  const count = useRef(0);
  return (
    <section>
      <Button onClick={() => setOpen(true)}>Remove saved view</Button>
      <p role="status">{removed ? "View removed" : `Requests: ${attempts}`}</p>
      <ConfirmAction
        open={open}
        onClose={() => setOpen(false)}
        title="Remove saved view?"
        description={
          <p>The saved view will be removed. Its tickets remain available.</p>
        }
        confirmLabel="Remove"
        cancelLabel="Cancel"
        closeLabel="Close confirmation"
        failureMessage="Could not remove the view. Try again."
        pending={pending}
        onConfirm={async () => {
          setPending(true);
          count.current++;
          setAttempts(count.current);
          await new Promise((resolve) => setTimeout(resolve, 150));
          if (count.current === 1) {
            // The caller can remain pending briefly after its promise rejects.
            setTimeout(() => setPending(false), 250);
            throw new Error("Temporary service failure");
          }
          setPending(false);
          setRemoved(true);
          setOpen(false);
        }}
      />
    </section>
  );
}
