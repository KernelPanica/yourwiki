import { configuredTaskReturnHref } from './document-actions.ts';
/** The destination renders only after Task performs its own current access check. */
export default function TaskReturnLink(){
 const href=configuredTaskReturnHref();
 return href?<a className="document-info-button" href={href} rel="noopener noreferrer">{document.documentElement.lang==='ru'?'Вернуться в YourTask':'Return to YourTask'}</a>:null;
}
