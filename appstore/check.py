"""Checks Apple's length limits in listing.md: the number in brackets after each heading."""
import os, re
text = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'listing.md'), encoding='utf-8').read()
for lang, part in re.findall(r'^# (Japanese|English)\n(.*?)(?=^# |\Z)', text, re.S | re.M):
    for name, limit, body in re.findall(r'^## (.*?) \((\d+)\)\n(.*?)(?=^## |\Z)', part, re.S | re.M):
        n = len(body.strip())
        print('%-9s %-17s %4d / %s %s' % (lang, name, n, limit, 'ok' if n <= int(limit) else 'TOO LONG'))
