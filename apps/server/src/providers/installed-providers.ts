// Source checkout supports all drivers. Release builds replace this list.
import type {Provider} from './connection-types.ts';
export const providerNames:readonly Provider[]=['local','google','onedrive','github','smb','sftp'];
export const supportsDriveMounts = true;
