import {openExistingDatabase} from '../../apps/server/src/database.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {DocumentService} from '../../apps/server/src/documents.ts';
const [databasePath,storagePath,actorId,...documentIds]=process.argv.slice(2);
if(!databasePath||!storagePath||!actorId||!documentIds.length)throw new Error('Usage: node tools/maintenance/regenerate-derived-preview.ts DB_PATH STORAGE_PATH ACTOR_ID DOCUMENT_ID...');
const db=(await openExistingDatabase(databasePath));
try{const store=await BlobStore.open(storagePath),service=new DocumentService(db,store);for(const id of documentIds)console.log(JSON.stringify({documentId:id,...(await service.requestPreview(actorId,id))}));}finally{(await db.close());}
