"""Reads and controls the apps of the cloud computer. Answers JSON lines the way the helper of the
desktop app does on a Mac and on Windows, so agents get the same tools here."""
import base64
import json
import re
import subprocess
import sys
import time

import gi

gi.require_version('Atspi', '2.0')
from gi.repository import Atspi, Gio  # noqa: E402

MOST = 420
SECONDS = 4
WIDTH, HEIGHT = 1280, 800
# Agents have tools of their own for the browser, which keep what the person typed there private.
CLOSED = re.compile(r'chrom|terminal|xterm|konsole|sudo|polkit', re.I)
BROWSER = 'Use the browser tools for the browser.'
SECRET = 'Only the person fills in this field. Use hand_over.'
ROLES = {
    'push button': 'button', 'button': 'button', 'toggle button': 'button',
    'check box': 'checkbox', 'switch': 'checkbox', 'radio button': 'radio',
    'combo box': 'combobox', 'entry': 'textbox', 'text': 'textbox', 'document text': 'textbox',
    'password text': 'password', 'link': 'link', 'menu': 'menuitem', 'menu item': 'menuitem',
    'check menu item': 'menuitem', 'radio menu item': 'menuitem', 'page tab': 'tab',
    'slider': 'slider', 'spin button': 'stepper', 'list item': 'row', 'tree item': 'row',
    'table cell': 'row', 'icon': 'row',
}
WORDS = {'label', 'heading', 'paragraph', 'static', 'status bar', 'info bar'}
KEYS = {
    'enter': 'Return', 'return': 'Return', 'escape': 'Escape', 'esc': 'Escape', 'tab': 'Tab',
    'space': 'space', 'backspace': 'BackSpace', 'delete': 'Delete', 'insert': 'Insert',
    'up': 'Up', 'down': 'Down', 'left': 'Left', 'right': 'Right', 'home': 'Home', 'end': 'End',
    'pageup': 'Prior', 'pagedown': 'Next', 'plus': 'plus', 'minus': 'minus',
}
MODIFIERS = {'cmd': 'ctrl', 'command': 'ctrl', 'ctrl': 'ctrl', 'control': 'ctrl', 'shift': 'shift',
             'alt': 'alt', 'option': 'alt'}


class Problem(Exception):
    pass


def tool(*args, text=None):
    return subprocess.run(['xdotool', *map(str, args)], input=text, capture_output=True,
                          text=True, timeout=15).stdout.strip()


def write(text):
    # Letters no key of the layout has take the desktop a moment to learn.
    delay = 40 if any(ord(letter) > 0x24F for letter in text) else 4
    for index, line in enumerate(text.replace('\r', '').split('\n')):
        if index:
            tool('key', 'Return')
        if line:
            tool('type', '--delay', delay, '--file', '-', text=line)


def clean(value, most=120):
    joined = ' '.join((value or '').split())
    return joined if len(joined) <= most else joined[:most - 1] + '…'


def quietly(work, other=None):
    # An app may take a control away while it is being read.
    try:
        return work()
    except Exception:
        return other


def kind_of(window):
    said = subprocess.run(['xprop', '-id', str(window), 'WM_CLASS'], capture_output=True,
                          text=True, timeout=5).stdout
    names = re.findall(r'"([^"]*)"', said)
    return {'Soffice': 'LibreOffice'}.get(names[-1], names[-1]) if names else ''


class Front:
    def __init__(self):
        self.window = tool('getactivewindow')
        self.pid = int(tool('getwindowpid', self.window) or 0) if self.window else 0
        self.kind = kind_of(self.window) if self.window else ''
        self.title = tool('getwindowname', self.window) if self.window else ''

    @property
    def closed(self):
        # A window that does not say what it is counts as one of them.
        return bool(self.window) and (not self.kind or bool(CLOSED.search(self.kind)))


def words_of(node, most=3000):
    text = quietly(node.get_text_iface)
    if not text:
        return ''
    count = quietly(lambda: Atspi.Text.get_character_count(text), 0)
    return quietly(lambda: Atspi.Text.get_text(text, 0, min(count, most)), '') or ''


def installed():
    return [app for app in Gio.AppInfo.get_all() if app.should_show()]


class Host:
    def __init__(self):
        Atspi.init()
        Atspi.set_timeout(1500, 3000)
        self.items = []
        self.pid = 0
        self.window = ''

    def handle(self, request):
        op = request.get('op')
        ref = int(request.get('ref') or 0)
        if op == 'look':
            return self.look()
        if op == 'apps':
            return self.apps()
        if op == 'open':
            return self.open(str(request.get('name') or ''))
        if op == 'press':
            return self.press(ref, request.get('double') is True)
        if op == 'point':
            self.guard()
            return self.click(int(request['x']), int(request['y']), request.get('double') is True)
        if op == 'type':
            return self.type(ref, str(request.get('text') or ''), request.get('add') is True)
        if op == 'key':
            return self.key(str(request.get('key') or ''))
        if op == 'scroll':
            return self.scroll(ref, float(request.get('screens') or 1))
        if op == 'resume':
            if self.window:
                tool('windowactivate', self.window)
            return None
        if op == 'screenshot':
            return self.screenshot()
        raise Problem('Unknown operation.')

    def guard(self):
        """Input goes to whatever is in front, so it must still be the app the model saw."""
        front = Front()
        if front.closed:
            raise Problem(BROWSER)
        if not front.pid or front.pid != self.pid:
            raise Problem((front.kind or 'The desktop') + ' came to the front. Look again.')

    def item(self, ref):
        if ref < 1 or ref > len(self.items):
            raise Problem(f'There is no element {ref}. Look again.')
        return self.items[ref - 1]

    def apps(self):
        found = []
        listed = subprocess.run(['xprop', '-root', '_NET_CLIENT_LIST'], capture_output=True,
                                text=True).stdout
        for window in re.findall(r'0x[0-9a-f]+', listed):
            kind = kind_of(window)
            if kind and kind != 'Tint2' and not CLOSED.search(kind):
                found.append(f"{kind} ({clean(tool('getwindowname', window))})")
        return found

    def open(self, name):
        wanted = name.strip().lower()
        if not wanted:
            raise Problem('Give the name of an app.')

        def names(app):
            return [app.get_display_name(), app.get_name(), (app.get_id() or '')[:-8],
                    app.get_generic_name() or '']

        ways = [lambda n: n == wanted, lambda n: n.startswith(wanted), lambda n: wanted in n]
        app = next((a for how in ways for a in installed()
                    if any(how(entry.lower()) for entry in names(a))), None)
        if not app:
            known = ', '.join(sorted({a.get_display_name() for a in installed()}))
            raise Problem(f'There is no app called {name}. There are: {known}.')
        kind = f"{app.get_id()} {app.get_executable()} {app.get_categories() or ''}"
        if 'WebBrowser' in kind:
            raise Problem(BROWSER)
        if CLOSED.search(kind) or 'TerminalEmulator' in kind:
            raise Problem(f'{name} is off limits for agents.')
        before = tool('getactivewindow')
        app.launch([], None)
        end = time.time() + 16
        while time.time() < end:
            time.sleep(0.15)
            front = Front()
            # LibreOffice shows a picture first, which is no window to work in.
            if front.window and front.window != before and front.title and front.pid:
                time.sleep(0.5)
                front = Front()
                self.pid, self.window, self.items = front.pid, front.window, []
                return None
        raise Problem(f'{name} did not open in time. Look again.')

    def look(self):
        self.items = []
        front = Front()
        self.pid, self.window = front.pid, front.window
        if front.closed:
            return {'app': 'The browser', 'closed': True, 'items': []}
        if not front.window:
            known = ', '.join(sorted({a.get_display_name() for a in installed()}))
            return {'app': 'Desktop', 'window': '', 'items': [
                {'text': 'No app is in front. Open one of: ' + known}]}
        desktop = Atspi.get_desktop(0)
        apps = [desktop.get_child_at_index(i) for i in range(desktop.get_child_count())]
        app = next((a for a in apps if a and quietly(a.get_process_id) == front.pid), None)
        found = []
        self.end = time.time() + SECONDS
        if app:
            app.clear_cache()
            tops = [app.get_child_at_index(i) for i in range(app.get_child_count())]
            tops = [t for t in tops if t and self.has(t, Atspi.StateType.SHOWING)]
            active = [t for t in tops if self.has(t, Atspi.StateType.ACTIVE)]
            popups = [t for t in tops if quietly(t.get_role_name) in ('window', 'menu', 'popup menu')]
            for top in dict.fromkeys(popups + (active or tops)):
                self.walk(top, found, 0)
        else:
            found.append({'text': 'This app shows no controls. Use computer_screenshot and x, y.'})
        cut = len(found) >= MOST or time.time() > self.end
        return {'app': front.kind, 'window': clean(front.title, 160), 'items': found, 'cut': cut}

    @staticmethod
    def has(node, state):
        return quietly(lambda: node.get_state_set().contains(state), False)

    def walk(self, node, found, depth):
        if len(found) >= MOST or time.time() > self.end or depth > 60:
            return
        states = quietly(node.get_state_set)
        if not states or not states.contains(Atspi.StateType.SHOWING):
            return
        kind = quietly(node.get_role_name, '') or ''
        role = ROLES.get(kind)
        name = clean(quietly(node.get_name, ''))
        if role:
            area = quietly(lambda: node.get_extents(Atspi.CoordType.SCREEN))
            if area and area.width > 0 and area.height > 0:
                self.items.append((node, role, area))
                value = ''
                if role in ('textbox', 'stepper', 'combobox'):
                    value = words_of(node)
                found.append({
                    'ref': len(self.items), 'role': role, 'name': name,
                    'value': value if role == 'textbox' else clean(value, 80),
                    'off': not states.contains(Atspi.StateType.SENSITIVE)
                    and not states.contains(Atspi.StateType.ENABLED),
                    'focused': states.contains(Atspi.StateType.FOCUSED),
                })
        elif kind in WORDS:
            words = clean(words_of(node, 600) or name, 600)
            if words:
                found.append({'text': words})
        if role in ('button', 'password', 'checkbox', 'radio', 'link', 'stepper'):
            return
        if kind == 'table' and (quietly(node.get_child_count, 0) or 0) > 10000:
            return self.sheet(node, found)
        for index in range(min(quietly(node.get_child_count, 0), 400)):
            child = quietly(lambda: node.get_child_at_index(index))
            if child:
                self.walk(child, found, depth + 1)

    def sheet(self, node, found):
        """A spreadsheet has a million cells, so only the filled ones on the screen are read."""
        area = quietly(lambda: node.get_extents(Atspi.CoordType.SCREEN))
        table = quietly(node.get_table_iface)
        if not area or not table:
            return
        corner = quietly(lambda: node.get_accessible_at_point(
            max(area.x, 0) + 6, max(area.y, 0) + 6, Atspi.CoordType.SCREEN))
        first = quietly(corner.get_index_in_parent, 0) if corner else 0
        columns = quietly(lambda: Atspi.Table.get_n_columns(table), 0) or 1
        top, left = divmod(max(first, 0), columns)
        empty = 0
        for row in range(top, top + 40):
            line = []
            for column in range(left, min(left + 14, columns)):
                cell = quietly(lambda: Atspi.Table.get_accessible_at(table, row, column))
                words = clean(words_of(cell, 200), 80) if cell else ''
                if words:
                    letter = ''
                    at = column + 1
                    while at:
                        at, rest = divmod(at - 1, 26)
                        letter = chr(65 + rest) + letter
                    line.append(f'{letter}{row + 1}={words}')
            if line:
                empty = 0
                found.append({'text': ' | '.join(line)})
            else:
                empty += 1
            if empty > 12 or time.time() > self.end:
                break
        found.append({'text': 'To reach a cell, type its address into the Name Box and press enter. '
                              'Then type without ref; tab and enter move on.'})

    def click(self, x, y, double=False):
        x, y = min(max(x, 0), WIDTH - 1), min(max(y, 0), HEIGHT - 1)
        tool('mousemove', x, y, 'click', '--repeat', 2 if double else 1, '--delay', 60, 1)
        time.sleep(0.08)

    def press(self, ref, double):
        self.guard()
        node, _role, _area = self.item(ref)
        area = quietly(lambda: node.get_extents(Atspi.CoordType.SCREEN))
        if not area or area.width <= 0:
            raise Problem(f'Element {ref} is gone. Look again.')
        self.click(area.x + area.width // 2, area.y + area.height // 2, double)

    def focused(self, node, depth=0):
        if depth > 60 or time.time() > self.end or not self.has(node, Atspi.StateType.SHOWING):
            return None
        if self.has(node, Atspi.StateType.FOCUSED):
            return node
        for index in range(min(quietly(node.get_child_count, 0), 200)):
            child = quietly(lambda: node.get_child_at_index(index))
            found = self.focused(child, depth + 1) if child else None
            if found:
                return found
        return None

    def type(self, ref, text, add):
        self.guard()
        if ref:
            node, role, area = self.item(ref)
            if role == 'password':
                raise Problem(SECRET)
            if not self.has(node, Atspi.StateType.FOCUSED):
                self.click(area.x + min(area.width // 2, 200), area.y + min(area.height // 2, 40))
            if role != 'row':
                tool('key', 'ctrl+End' if add else 'ctrl+a')
        else:
            self.end = time.time() + 2
            desktop = Atspi.get_desktop(0)
            for index in range(desktop.get_child_count()):
                app = desktop.get_child_at_index(index)
                if not app or quietly(app.get_process_id) != self.pid:
                    continue
                for at in range(app.get_child_count()):
                    top = app.get_child_at_index(at)
                    node = self.focused(top) if top else None
                    if node and quietly(node.get_role_name) == 'password text':
                        raise Problem(SECRET)
        if text:
            write(text)
        elif ref and not add:
            tool('key', 'BackSpace')
        time.sleep(0.05)

    def key(self, chord):
        self.guard()
        parts = [part for part in chord.lower().replace(' ', '').split('+') if part]
        if not parts:
            raise Problem('Give a key.')
        held = [MODIFIERS.get(part) for part in parts[:-1]]
        last = parts[-1]
        key = KEYS.get(last) or (last if re.fullmatch(r'f([1-9]|1[0-2])', last) else None)
        key = key.upper() if key and re.fullmatch(r'f\d+', key) else key
        if not key and len(last) == 1:
            key = f'U{ord(last):04X}'
        if not key or None in held:
            raise Problem(f'There is no key {chord}.')
        # These belong to the system, not to the app in front.
        if {'ctrl', 'alt'} <= set(held) or ('alt' in held and key in ('F2', 'Tab')):
            raise Problem(f'{chord} is not available.')
        tool('key', '+'.join([*held, key]))
        time.sleep(0.05)

    def scroll(self, ref, screens):
        self.guard()
        if ref:
            area = self.item(ref)[2]
            x, y = area.x + area.width // 2, area.y + area.height // 2
        else:
            place = dict(re.findall(r'(\w+)=(-?\d+)',
                                    tool('getwindowgeometry', '--shell', self.window)))
            x = int(place.get('X', 0)) + int(place.get('WIDTH', WIDTH)) // 2
            y = int(place.get('Y', 0)) + int(place.get('HEIGHT', HEIGHT)) // 2
        times = max(1, min(60, round(abs(screens) * 8)))
        tool('mousemove', x, y, 'click', '--repeat', times, '--delay', 8, 5 if screens > 0 else 4)
        time.sleep(0.1)

    def screenshot(self):
        taken = subprocess.run(
            ['ffmpeg', '-loglevel', 'error', '-f', 'x11grab', '-video_size', f'{WIDTH}x{HEIGHT}',
             '-i', ':7', '-frames:v', '1', '-q:v', '4', '-f', 'mjpeg', '-'],
            capture_output=True, timeout=10).stdout
        if not taken:
            raise Problem('The picture could not be taken.')
        return {'image': base64.b64encode(taken).decode()}


def main():
    host = Host()
    for line in sys.stdin:
        try:
            request = json.loads(line)
        except ValueError:
            continue
        answer = {'id': request.get('id')}
        try:
            answer['ok'] = host.handle(request)
        except Problem as problem:
            answer['error'] = str(problem)
        except Exception as error:
            print(repr(error), file=sys.stderr, flush=True)
            answer['error'] = 'The app did not answer. Look again.'
        print(json.dumps(answer), flush=True)


main()
