import type {SyntheticEvent} from 'react';

// Preview assets have their own sandboxed document and do not inherit app CSS.
export function stylePreviewScrollbars(event:SyntheticEvent<HTMLIFrameElement>){
  const preview=event.currentTarget.contentDocument;
  if(!preview?.head||preview.getElementById('yourwiki-preview-scrollbars'))return;
  const style=preview.createElement('style');
  style.id='yourwiki-preview-scrollbars';
  style.textContent=':root,:root *{scrollbar-width:none!important;scrollbar-gutter:auto!important}:root::-webkit-scrollbar,:root *::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}';
  preview.head.append(style);
}
