import {compileInstallationCss} from '@yourworkspace/client/compile-css';

const css = '.card{color:var(--yws-color-text)}' +
  '@media (prefers-color-scheme: dark) and (min-width: 720px){.card{outline:2px solid currentColor}}';
console.log(compileInstallationCss(css, process.argv[2] ?? 'dark'));
