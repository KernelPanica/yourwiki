import { useState } from "react";
import { ProviderLoginPage, safeLoginReturn } from "@yourworkspace/ui";
import "@yourworkspace/ui/styles.css";

// The application starts its own OIDC flow and enforces MFA on its server.
async function loadProvider(signal: AbortSignal) {
  const response = await fetch("/api/v1/auth/config", { signal });
  if (!response.ok) throw new Error("Cannot load sign-in settings");
  const { provider } = await response.json();
  if (provider === "external" || provider === "yourspace") return provider;
  throw new Error("Unknown sign-in provider");
}

export function ProviderLoginExample() {
  const [locale, setLocale] = useState<"ru" | "en">("ru");
  const params = new URLSearchParams(location.search);
  const target = safeLoginReturn(params.get("returnTo"), path => path === "/" || /^\/tickets\/[^/]+$/.test(path));
  return (
    <ProviderLoginPage
      product="YourTask"
      locale={locale}
      onLocaleChange={setLocale}
      loadProvider={loadProvider}
      loginHref={
        "/api/v1/auth/login?" + new URLSearchParams({ returnTo: target })
      }
      errorCode={params.get("error")}
      hint={
        locale === "ru"
          ? "Профиль создаётся при первом входе."
          : "Your profile is created on first sign-in."
      }
    />
  );
}
