class Rejected(Exception):
    def __init__(self, code):
        self.code = code


def reject(code='PROVIDER_INVALID_REFERENCE'):
    raise Rejected(code)


def key(value, empty=False):
    if not isinstance(value, str) or len(value) > 4096 or (not value and not empty):
        reject()
    # Colons/ADS, DOS path aliases, UNC names and dot components are forbidden
    # for both protocols so a reference has the same meaning in every caller.
    if value and any(not p or p in ('.', '..') or p[-1] in '. ' or
                     any(ord(c) < 32 or c in '\\:*?"<>|' for c in p)
                     for p in value.split('/')):
        reject()
    return value


