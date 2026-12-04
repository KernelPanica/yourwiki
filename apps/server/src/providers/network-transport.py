"""Private one-operation bridge. Credentials arrive exclusively on stdin.

stdout is a bounded JSON control channel; file bytes use private local staging.
Remote rename is optimistic concurrency, not a server-side compare-and-swap.
"""
import hashlib
import json
import re
import stat
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from network_common import Rejected, key, reject

CHUNK = 65536
MAX_ENTRIES = 10000


def emit(value):
    print(json.dumps(value, separators=(',', ':')), flush=True)


def identity(info):
    return [str(getattr(info, field, '')) for field in
            ('st_size', 'st_mtime', 'st_mtime_ns', 'st_ino', 'st_ctime_ns')]


def scan(client, reference, limit, destination=None):
    before = client.validate(reference)
    if before.st_size > limit:
        reject('PROVIDER_EXPORT_LIMIT')
    digest, count = hashlib.sha256(), 0
    with client.open(reference, 'rb') as stream:
        while True:
            chunk = stream.read(CHUNK)
            if not chunk:
                break
            count += len(chunk)
            if count > limit:
                reject('PROVIDER_EXPORT_LIMIT')
            digest.update(chunk)
            if destination:
                destination.write(chunk)
    after = client.validate(reference)
    if identity(before) != identity(after) or count != after.st_size:
        reject('PROVIDER_CONFLICT')
    value = digest.hexdigest()
    return {'fingerprint': json.dumps(['network-v1', *identity(after), value], separators=(',', ':')),
            'digest': value, 'size': count}


def execute(request):
    provider, config = request['provider'], request['config']
    if provider == 'sftp':
        from network_sftp import SFTP
        client = SFTP(config)
    elif provider == 'smb':
        from network_smb import SMB
        client = SMB(config)
    else:
        reject()
    uncertain = False
    temporary = None
    owned = False
    try:
        action, reference, limit = request['action'], request.get('reference', ''), request['limit']
        key(reference, empty=action in ('probe', 'list'))
        if action == 'probe':
            client.validate('', directory=True)
            return {}
        if action == 'list':
            client.validate(reference, directory=True)
            result = []
            for name, info in client.listing(reference):
                key(name)
                if '/' in name:
                    reject()
                if name.startswith('.yourwiki-delivery-') or stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
                    continue
                if not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
                    continue
                if len(result) >= MAX_ENTRIES:
                    reject('PROVIDER_EXPORT_LIMIT')
                item = {'reference': '/'.join(p for p in (reference, name) if p), 'name': name,
                        'kind': 'folder' if stat.S_ISDIR(info.st_mode) else 'file'}
                if item['kind'] == 'file':
                    item['size'] = info.st_size
                result.append(item)
            client.validate(reference, directory=True)
            return result
        if action == 'read':
            with open(request['file'], 'xb') as output:
                return scan(client, reference, limit, output)
        operation = request['operationId']
        if not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}', operation):
            reject()
        parent = reference.rpartition('/')[0]
        temporary = '/'.join(p for p in (parent, '.yourwiki-delivery-' + operation) if p)
        client.validate(parent, directory=True)
        if action == 'retire':
            try:
                client.validate(temporary)
                client.remove(temporary)
            except FileNotFoundError:
                pass
            return {}

        def baseline():
            if action == 'replace':
                if scan(client, reference, limit)['fingerprint'] != request['baseline']:
                    reject('PROVIDER_CONFLICT')
            elif client.validate(reference, missing=True) is not None:
                reject('PROVIDER_CONFLICT')

        baseline()
        target = request['target']
        digest, count = hashlib.sha256(), 0
        # Exclusive create prevents overwriting another operation's staging file.
        with client.open(temporary, 'wx' if provider == 'sftp' else 'xb') as output:
            owned = True
            with open(request['file'], 'rb') as source:
                while True:
                    chunk = source.read(CHUNK)
                    if not chunk:
                        break
                    count += len(chunk)
                    if count > limit or count > target['size']:
                        reject('PROVIDER_EXPORT_LIMIT')
                    digest.update(chunk)
                    output.write(chunk)
            output.flush()
        if count != target['size'] or digest.hexdigest() != target['digest']:
            reject('PROVIDER_SOURCE_CHANGED')
        # A fresh lease/config check occurs in the parent after staging, before
        # the final baseline read and remote namespace mutation.
        emit({'ready': True})
        if sys.stdin.readline(128).strip() != 'commit':
            reject('PROVIDER_CANCELLED')
        baseline()
        client.validate(parent, directory=True)
        client.validate(temporary)
        uncertain = True
        client.rename(temporary, reference, action == 'replace')
        owned = False
        proof = scan(client, reference, limit)
        if proof['digest'] != target['digest'] or proof['size'] != target['size']:
            reject('PROVIDER_CONFLICT')
        return proof
    except Exception as error:
        # Never expose a transport exception: it may embed credentials or paths.
        code = error.code if isinstance(error, Rejected) else 'ACCESS_DENIED' if isinstance(error, PermissionError) else 'PROVIDER_UNAVAILABLE'
        emit({'error': code, 'outcome': 'unknown' if uncertain else 'not_written'})
        return None
    finally:
        if owned and temporary:
            try:
                client.validate(temporary)
                client.remove(temporary)
            except Exception:
                pass
        client.close()


if __name__ == '__main__':
    try:
        # Config is small; rejecting an excessive control frame avoids unbounded
        # allocations even when invoked outside the TypeScript caller.
        line = sys.stdin.readline(262145)
        if len(line) > 262144:
            reject()
        request = json.loads(line)
        if request.get('provider') not in ('sftp', 'smb') or not isinstance(request.get('limit'), int) or not 0 <= request['limit'] <= 4 * 1024**3:
            reject()
        result = execute(request)
        if result is not None:
            emit({'result': result})
    except Exception as error:
        emit({'error': error.code if isinstance(error, Rejected) else 'PROVIDER_UNAVAILABLE', 'outcome': 'not_written'})
