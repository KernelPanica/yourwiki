import { avatarInitials, html } from "@yourworkspace/core";

export function accountLabel(displayName: string) {
  const initials = avatarInitials(displayName, "words");
  return html`<span aria-hidden="true">${initials}</span> <span>${displayName}</span>`.toString();
}
