import {bindShellMenu, renderProductSwitcher, renderProfileMenu, renderTopBar} from '@yourworkspace/shell-ui';
import '@yourworkspace/shell-ui/styles.css';

export function mountTopBar(host: HTMLElement, csrf: string) {
  const switcherHtml = renderProductSwitcher({
    currentId:'yourwiki', label:'Продукты', openLabel:'Открыть список продуктов', currentLabel:'Текущий продукт',
    products:[{id:'yourwiki', name:'YourWiki', href:'/', description:'Документы'}],
  });
  const endHtml = renderProfileMenu({
    label:'Меню профиля', name:'Анна Орлова',
    items:[
      {label:'Мой профиль', icon:'profile', href:'/account'},
      {label:'Выйти', icon:'logout', method:'post', action:'/logout', fields:{csrf}},
    ],
  });
  host.innerHTML = renderTopBar({label:'Продукты', switcherHtml, endHtml});
  const cleanup = Array.from(host.querySelectorAll('details'), details =>
    bindShellMenu(details,{hover:details.classList.contains('shell-profile')}));
  return () => cleanup.forEach(dispose => dispose());
}
