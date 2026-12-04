import {createPublicCache as createSharedPublicCache} from "@yourworkspace/cache/public-cache";
import {createCache,cacheType} from "./installed-cache.ts";
export function createPublicCache(namespace:string){return createSharedPublicCache({namespace,provider:cacheType,createCache});}
