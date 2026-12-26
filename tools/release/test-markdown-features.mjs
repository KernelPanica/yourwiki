import assert from 'node:assert/strict';
import {test} from 'node:test';
import {renderGithubMarkdown} from '../../apps/server/src/text/github-markdown.ts';
import {decodeTextDocument,encodeVisualDocument} from '../../apps/server/src/text/codec.ts';

test('Markdown formatting preserves advanced source and renders safe requested structures',()=>{
 const source='[Example](https://example.com) (пример)[example.com]\n\n**bold** _italic_ ~~strike~~ <u>underline</u>\n\n`inline code`\n\n```js\nconst answer = 42;\n```\n\n<details>\n<summary>Spoiler</summary>\n\nHidden **content**\n\n</details>\n\n- first\n- second\n\n1. ordered\n\n| Name | Value |\n| --- | --- |\n| answer | 42 |\n\n![Image](/api/documents/doc/attachments/image/image)';
 const html=renderGithubMarkdown(source,{documentId:'doc'});
 for(const expected of ['<strong>bold</strong>','<em>italic</em>','<s>strike</s>','<u>underline</u>','<code>inline code</code>','<pre><code class="language-js">','<details>','<summary>Spoiler</summary>','Hidden <strong>content</strong>','<ul>','<ol>','<table>','<img src="/api/documents/doc/attachments/image/image"'])assert.ok(html.includes(expected),expected);
 assert.match(html,/<a href="https:\/\/example.com"[^>]*>пример<\/a>/);
 assert.equal(decodeTextDocument(source).markdown,source);
 assert.equal(decodeTextDocument(source).visualAllowed,false);
 assert.throws(()=>encodeVisualDocument(source,{markdown:'flattened'}),/TEXT_FORMAT_UNSUPPORTED/);
});

test('alternate links leave code and ordinary parentheses intact and reject executable URLs',()=>{
 const html=renderGithubMarkdown('`(literal)[example.com]`\n\n```\n(literal)[example.com]\n```\n\n(aside) **bold**\n\n[standard](https://example.com/path)\n\n(unsafe)[javascript:alert] (unsafe)[https://user:pass@example.com]');
 assert.match(html,/<code>\(literal\)\[example.com\]<\/code>/);
 assert.match(html,/<pre><code>\(literal\)\[example.com\]/);
 assert.match(html,/\(aside\) <strong>bold<\/strong>/);
 assert.match(html,/<a href="https:\/\/example.com\/path"/);
 assert.doesNotMatch(html,/<a[^>]*href="(?:javascript:|https:\/\/user:pass@)/);
});

test('formatting sanitization retains inert spoiler and underline, attachment images stay document-scoped',()=>{
 const html=renderGithubMarkdown('<u onclick="evil()">Under</u>\n\n<details onclick="evil()"><summary>Secret</summary><script>evil()</script>Hidden</details>\n\n![other](/api/documents/other/attachments/image/image) ![remote](https://example.com/image.png)',{documentId:'doc'});
 assert.match(html,/<u>Under<\/u>/);
 assert.match(html,/<details><summary>Secret<\/summary>Hidden<\/details>/);
 assert.doesNotMatch(html,/onclick|<script|<img/);
});

test('saved Markdown source reloads unchanged and uses the same preview pipeline',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {buildApp}=await import('../../apps/server/src/app.ts');
 const {openDatabase}=await import('../../apps/server/src/database.ts');
 const {BlobStore}=await import('../../apps/server/src/storage/blobs.ts');
 const {DocumentService}=await import('../../apps/server/src/documents.ts');
 const {createSession}=await import('../../apps/server/src/auth/sessions.ts');
 const root=await mkdtemp(join(tmpdir(),'wiki-markdown-features-'));
 const db=(await openDatabase(':memory:')),storage=await BlobStore.open(root),origin='https://wiki.example.test';
 const app=(await buildApp({database:db,storage,publicUrl:origin}));
 t.after(async()=>{await app.close();(await db.close());await rm(root,{recursive:true,force:true});});
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('owner','owner','Owner','!','giga'); INSERT INTO groups(id,name) VALUES('team','Team'); INSERT INTO memberships VALUES('owner','team');"));
 const initial=await new DocumentService(db,storage).create({localOnly:true,userId:'owner',groupId:'team',parentId:null,title:'Features.md',format:'md'},(async function*(){yield Buffer.from('# Before');})());
 const session=(await createSession(db,'owner')),headers={origin,cookie:'yourwiki_v2_session='+session.token,'x-csrf-token':session.csrf};
 const url='/api/documents/'+initial.documentId+'/text';
 const source='# Updated\n\n<u>underlined</u> (пример)[example.com]\n\n<details>\n<summary>Hidden</summary>\n\n**Secret**\n\n</details>';
 const save=await app.inject({method:'PUT',url,headers,payload:{baseRevision:1,mode:'source',source}});
 assert.equal(save.statusCode,200,save.body);
 const read=await app.inject({url,headers});
 assert.equal(read.statusCode,200,read.body);
 assert.equal(read.json().source,source);
 assert.equal(read.json().revision,2);
 const preview=await app.inject({method:'POST',url:url+'/preview',headers,payload:{source:read.json().source}});
 assert.equal(preview.statusCode,200,preview.body);
 assert.equal(preview.json().html,renderGithubMarkdown(source,{documentId:initial.documentId}));
 assert.match(preview.json().html,/<u>underlined<\/u>/);
 assert.match(preview.json().html,/<summary>Hidden<\/summary>/);
 assert.match(preview.json().html,/<a href="https:\/\/example.com"[^>]*>пример<\/a>/);
});
