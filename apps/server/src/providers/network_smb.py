import errno
import stat
from network_common import key, reject

MAX_ENTRIES = 10000

class SMB:
    def __init__(self, config):
        import smbclient
        self.client = smbclient
        self.port = int(config.get('port', 445))
        host, share = config['host'], key(config['share'])
        if '/' in share or any(c in host for c in '/\\\x00'):
            reject()
        root = key(config.get('root', '').strip('/\\').replace('\\', '/'), empty=True)
        self.root = '\\\\' + host + '\\' + share
        self.prefix = self.root
        self.root_reference = root
        username = (config['domain'] + '\\' if config.get('domain') else '') + config['username']
        smbclient.register_session(host, username=username, password=config['password'],
                                   port=self.port, connection_timeout=15, require_signing=True)
        self.root += ('\\' + root.replace('/', '\\')) if root else ''
        self.validate('', directory=True)

    def path(self, reference):
        value = key(reference, empty=True)
        return self.root + ('\\' + value.replace('/', '\\') if value else '')

    def lstat(self, path):
        try:
            return self.client.lstat(path, port=self.port)
        except OSError as error:
            # smbprotocol returns SMBOSError for a missing object.
            if error.errno == errno.ENOENT:
                raise FileNotFoundError(errno.ENOENT, 'Missing object') from error
            raise

    def validate(self, reference, directory=False, missing=False):
        key(reference, empty=True)
        parts = '/'.join(p for p in (self.root_reference, reference) if p).split('/')
        current = self.prefix
        info = self.lstat(current)
        for index, part in enumerate(p for p in parts if p):
            current += '\\' + part
            try:
                info = self.lstat(current)
            except FileNotFoundError:
                if missing and index == len(parts)-1:
                    return None
                raise
            # Reject junctions and every other reparse point as well as symlinks.
            if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
                reject()
            if index < len(parts)-1 and not stat.S_ISDIR(info.st_mode):
                reject()
        if directory and not stat.S_ISDIR(info.st_mode):
            reject()
        if not directory and not (stat.S_ISREG(info.st_mode) or missing):
            reject()
        return info

    def open(self, reference, mode):
        return self.client.open_file(self.path(reference), mode=mode, port=self.port)

    def listing(self, reference):
        result = []
        with self.client.scandir(self.path(reference), port=self.port) as entries:
            for entry in entries:
                if len(result) >= MAX_ENTRIES:
                    reject('PROVIDER_EXPORT_LIMIT')
                result.append((entry.name, entry.stat(follow_symlinks=False)))
        return result

    def rename(self, source, target, replace):
        action = self.client.replace if replace else self.client.rename
        action(self.path(source), self.path(target), port=self.port)

    def remove(self, reference):
        self.client.remove(self.path(reference), port=self.port)

    def close(self):
        self.client.reset_connection_cache(fail_on_error=False)
