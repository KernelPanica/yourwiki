import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canvasLinkTarget, documentHref } from '../src/content-parity/canvas-links.ts';

test('canvas HTTP links are parsed and retain query and fragment', () => {
  assert.deepEqual(canvasLinkTarget(' HTTPS://Example.com/guide?q=hello%20world#section '), {
    href: 'https://example.com/guide?q=hello%20world#section',
    external: true,
  });
  assert.deepEqual(canvasLinkTarget('http://localhost:8080/'), { href: 'http://localhost:8080/', external: true });
});
test('canvas navigation rejects active schemes, protocol-relative URLs and malformed destinations', () => {
  for (const href of [
    'javascript:alert(1)',
    'data:text/html,test',
    'file:///etc/passwd',
    'mailto:me@example.com',
    '//evil.test/path',
    '/documents/../settings',
    '/documents/%2f%2fevil.test',
    '/documents/%5cevil',
    '/documents/%00',
    '/documents/%ZZ',
    'https://',
    'https://example.com\\@evil.test',
    'https://user:password@example.com',
    'https://example.com/\nattack',
    'https://example.com/a b',
    '/settings',
    '/api/documents/id',
  ])
    assert.equal(canvasLinkTarget(href), null, href);
});
test('canvas opens Wiki document routes without changing access to other routes', () => {
  const id = '6e6c4731-e2f0-49cf-998b-9bf7c01a6443';
  assert.equal(documentHref(id), '/documents/' + id);
  assert.deepEqual(canvasLinkTarget('/documents/' + id + '?view=read#heading'), {
    href: '/documents/' + id + '?view=read#heading',
    external: false,
  });
  assert.deepEqual(canvasLinkTarget('/documents/resource%3Adoc'), {
    href: '/documents/resource%3Adoc',
    external: false,
  });
  for (const path of [
    'notes.md',
    'folder/notes.md',
    '/home/user/notes.md',
    '../notes.md',
    'not-a-uuid',
    '6e6c4731-e2f0-49cf-998b-9bf7c01a644z',
  ])
    assert.equal(documentHref(path), null, path);
});
