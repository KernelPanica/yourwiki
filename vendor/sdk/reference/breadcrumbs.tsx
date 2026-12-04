import { useState, type MouseEvent } from "react";
import { Breadcrumbs } from "@yourworkspace/ui";

export function BreadcrumbsExample() {
  const [destination, setDestination] = useState("No client navigation");
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    setDestination(event.currentTarget.getAttribute("href")!);
  };
  return (
    <section style={{ width: 280, maxWidth: "100%" }}>
      <Breadcrumbs
        label="File path"
        items={[
          {
            id: "home",
            label: "Files",
            href: "/?breadcrumb-home=1",
            onClick: follow,
          },
          {
            id: "team",
            label: "Research and product design",
            href: "/?breadcrumb-team=1",
            onClick: follow,
          },
          {
            id: "folder",
            label: "Release planning and documentation",
            href: "/?breadcrumb-folder=1",
            onClick: follow,
          },
          { id: "current", label: "Review notes", current: true },
        ]}
      />
      <p role="status">{destination}</p>
    </section>
  );
}
