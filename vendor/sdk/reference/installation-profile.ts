import {brandPalette, installationProfile, selectedPalette, selectedColorMode} from "@yourworkspace/tokens/palettes";
/** Build-selected metadata for first-paint server HTML and standalone SVG fallbacks. */
export const installedDesign = {palette:selectedPalette, colorMode:selectedColorMode, brand:brandPalette};
export const rootAttributes = {"data-yws-palette":installationProfile.palette};
