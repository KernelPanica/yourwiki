// Developer checkout. Release builds generate this module from the installation selection.
import type {Provider} from './connection-types.ts';
import * as local from './drivers/local.ts';
import * as google from './drivers/google.ts';
import * as onedrive from './drivers/onedrive.ts';
import * as github from './drivers/github.ts';
import * as sftp from './drivers/sftp.ts';
import * as smb from './drivers/smb.ts';
import type {StorageDriver} from './storage-driver.ts';
export const installedDrivers: Partial<Record<Provider, StorageDriver>> = {local, google, onedrive, github, sftp, smb};
