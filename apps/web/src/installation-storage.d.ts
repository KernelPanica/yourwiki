declare module 'yourwiki:storage-installation' {
  export const providers: Record<string, {label:string; fields:{key:string;label:string;secret?:boolean;optional?:boolean;placeholder?:string;number?:boolean}[]}>;
}
declare const __GOOGLE_STORAGE__: boolean;
