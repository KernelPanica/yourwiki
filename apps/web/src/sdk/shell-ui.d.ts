type Translation = {
    ru: string;
    en: string;
};
type Icon = 'profile' | 'settings' | 'logout' | 'chevron' | 'check';
export declare function renderShellIcon(icon: Icon, className?: string): string;
export interface ShellProduct {
    id: string;
    name: string;
    href: string;
    description?: string;
    logo?: string;
    fallbackLogo?: string;
    descriptionTranslations?: Translation;
    /** Trusted application-owned SVG only. */ markHtml?: string;
}
export interface ProductSwitcherOptions {
    products: readonly ShellProduct[];
    currentId: string;
    label: string;
    openLabel: string;
    currentLabel: string;
    id?: string;
    triggerMarkHtml?: string;
    translations?: Partial<Record<'openLabel' | 'currentLabel' | 'label', Translation>>;
}
export declare function renderProductSwitcher(options: ProductSwitcherOptions): string;
/** Composes markup returned by the switcher/profile renderers or trusted application controls. */
export declare function renderTopBar({ label, switcherHtml, endHtml }: {
    label: string;
    switcherHtml: string;
    endHtml?: string;
}): string;
interface AvatarOptions {
    name: string;
    initials?: string;
    src?: string;
    className?: string;
}
export declare function renderAvatar({ name, initials, src, className }: AvatarOptions): string;
interface ShellAction {
    label: string;
    action?: string;
    method?: 'post';
    fields?: Record<string, string>;
    className?: string;
    icon?: Icon;
}
export declare function renderLogout(item: ShellAction): string;
export interface ProfileMenuOptions {
    label: string;
    menuLabel?: string;
    name?: string;
    subtitle?: string;
    avatarHtml?: string;
    id?: string;
    items: readonly (ShellAction & {
        href?: string;
    })[];
    /** Trusted application-owned controls only. */ extraHtml?: string;
}
export declare function renderProfileMenu(options: ProfileMenuOptions): string;
export interface ProductAccentSharing {
    /** Explicit installation-owned parent domain; never inferred from the current host. */
    domain: string;
    origins: Partial<Record<'yourspace' | 'yourwiki' | 'yourtask' | 'yourdash', string>>;
}
interface MenuOptions {
    hover?: boolean;
    itemSelector?: string;
    onOpen?: () => void;
    accentSharing?: ProductAccentSharing | false;
}
/** Use on pages without a service menu. No cookie access is needed. */
export declare function bindProductFavicon(doc: Document, id: string): () => void;
export declare function bindShellMenu(details: HTMLDetailsElement, options?: MenuOptions): () => void;
export declare function bindPopupMenu(trigger: HTMLElement, panel: HTMLElement, options?: MenuOptions): () => void;
export interface ProductTourStep {
    title: string;
    text: string;
    target: string | (() => Element | null | undefined);
    path?: string;
    prepare?: () => void | Promise<void>;
    cleanup?: () => void;
    action?: string;
    onAction?: () => void;
}
export interface ProductTourOptions {
    language: 'ru' | 'en';
    steps: ProductTourStep[];
    resumeKey?: string;
    onFinish?: (outcome: 'completed' | 'skipped') => void;
}
export declare function hasPendingTour(key: string): boolean;
/** The product owns account state and routing. A dialog keeps highlighted controls read-only. */
export declare function showProductTour({ language, steps, resumeKey, onFinish }: ProductTourOptions): () => void;
export {};
