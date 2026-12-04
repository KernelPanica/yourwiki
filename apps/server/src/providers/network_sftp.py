import io
import posixpath
import stat
from network_common import key, reject

MAX_ENTRIES = 10000

class SFTP:
    def __init__(self, config):
        import paramiko
        self.owner = paramiko.SSHClient()
        host = config['host']
        port = int(config.get('port', 22))
        name = host if port == 22 else '[%s]:%s' % (host, port)
        pin = config.get('host_key', '')
        if not isinstance(pin, str) or not pin or '\n' in pin or '\r' in pin:
            reject('ACCESS_DENIED')
        # Keep the legacy explicit public-key format: "ssh-ed25519 AAAA...".
        entry = paramiko.hostkeys.HostKeyEntry.from_line(name + ' ' + pin)
        if not entry or not entry.key:
            reject('ACCESS_DENIED')
        self.owner.get_host_keys().add(name, entry.key.get_name(), entry.key)
        private = None
        if config.get('private_key'):
            for cls in (paramiko.Ed25519Key, paramiko.ECDSAKey, paramiko.RSAKey):
                try:
                    private = cls.from_private_key(io.StringIO(config['private_key']),
                                                   password=config.get('key_passphrase') or None)
                    break
                except (ValueError, paramiko.SSHException):
                    continue
            if private is None:
                reject('ACCESS_DENIED')
        self.owner.connect(host, port=port, username=config['username'],
                           password=config.get('password') or None, pkey=private,
                           allow_agent=False, look_for_keys=False, timeout=10,
                           auth_timeout=15, banner_timeout=15)
        self.client = self.owner.open_sftp()
        self.client.get_channel().settimeout(45)
        self.root = config.get('root', '/')
        if not isinstance(self.root, str) or not self.root.startswith('/'):
            reject()
        self.root = '/' + key(self.root.strip('/'), empty=True)
        self.root = self.root.rstrip('/') or '/'
        # Reject symlinks even in the configured root, not merely below it.
        self.validate('', directory=True)

    def path(self, reference):
        return posixpath.join(self.root, key(reference, empty=True))

    def lstat(self, path):
        return self.client.lstat(path)

    def validate(self, reference, directory=False, missing=False):
        target = self.path(reference)
        current = '/'
        parts = target.strip('/').split('/') if target != '/' else []
        info = self.lstat('/')
        for index, part in enumerate(parts):
            current = posixpath.join(current, part)
            try:
                info = self.lstat(current)
            except FileNotFoundError:
                if missing and index == len(parts)-1:
                    return None
                raise
            if stat.S_ISLNK(info.st_mode):
                reject()
            if index < len(parts)-1 and not stat.S_ISDIR(info.st_mode):
                reject()
        if directory and not stat.S_ISDIR(info.st_mode):
            reject()
        if not directory and not (stat.S_ISREG(info.st_mode) or missing):
            reject()
        return info

    def open(self, reference, mode):
        return self.client.open(self.path(reference), mode)

    def listing(self, reference):
        for index, item in enumerate(self.client.listdir_iter(self.path(reference))):
            if index >= MAX_ENTRIES:
                reject('PROVIDER_EXPORT_LIMIT')
            yield item.filename, item

    def rename(self, source, target, replace):
        if replace:
            self.client.posix_rename(self.path(source), self.path(target))
        else:
            # Standard SFTP rename fails when the destination exists.
            self.client.rename(self.path(source), self.path(target))

    def remove(self, reference):
        self.client.remove(self.path(reference))

    def close(self):
        self.owner.close()
