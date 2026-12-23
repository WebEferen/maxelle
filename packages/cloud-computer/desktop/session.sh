#!/bin/bash
# The desktop of the cloud computer. Runs as its own user, inside a D-Bus session, and ends as the
# helper that reads and controls the apps.
here="$(dirname "$0")"
export DISPLAY=:7 LANG=C.UTF-8 NO_AT_BRIDGE=0 GTK_MODULES=gail:atk-bridge SAL_USE_VCLPLUGIN=gtk3
export XDG_CONFIG_HOME="$HOME/.config" XDG_CURRENT_DESKTOP=XFCE GTK_A11Y=atspi
export XDG_RUNTIME_DIR="/tmp/run-$(id -u)"
mkdir -p "$XDG_RUNTIME_DIR" "$HOME/Documents" "$HOME/Downloads" "$HOME/.local/share/applications"
chmod 700 "$XDG_RUNTIME_DIR"
cd "$HOME" || exit 1

mkdir -p .config/gtk-3.0 .config/gtk-4.0 .config/tint2 .config/xfce4/xfconf/xfce-perchannel-xml
cat > .config/gtk-3.0/settings.ini <<'X'
[Settings]
gtk-theme-name=Greybird-dark
gtk-icon-theme-name=Papirus-Dark
gtk-font-name=Inter 10
gtk-application-prefer-dark-theme=1
gtk-cursor-theme-size=24
X
cp .config/gtk-3.0/settings.ini .config/gtk-4.0/settings.ini
cat > .config/xfce4/xfconf/xfce-perchannel-xml/xfwm4.xml <<'X'
<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfwm4" version="1.0"><property name="general" type="empty">
<property name="theme" type="string" value="Greybird-dark"/>
<property name="title_font" type="string" value="Inter Semi-Bold 10"/>
<property name="button_layout" type="string" value="O|HMC"/>
<property name="workspace_count" type="int" value="1"/>
<property name="placement_mode" type="string" value="center"/>
<property name="placement_ratio" type="int" value="100"/>
<property name="use_compositing" type="bool" value="true"/>
<property name="show_dock_shadow" type="bool" value="false"/>
<property name="margin_bottom" type="int" value="0"/>
</property></channel>
X
cat > .local/share/applications/maxelle-browser.desktop <<X
[Desktop Entry]
Type=Application
Name=Browser
Icon=web-browser
Exec=$here/open-browser %u
Categories=Network;WebBrowser;
MimeType=x-scheme-handler/http;x-scheme-handler/https;text/html;
X
# Settings of the desktop itself and tools without a window of their own.
for name in thunar-bulk-rename thunar-settings org.xfce.mousepad-settings libreoffice-startcenter \
  libreoffice-xsltfilter tint2 tint2conf vim python3.14 xfce-wm-settings xfce-wmtweaks-settings \
  xfce-workspaces-settings; do
  printf '[Desktop Entry]\nType=Application\nName=%s\nExec=true\nHidden=true\n' "$name" \
    > ".local/share/applications/$name.desktop"
done
office=.config/libreoffice/4/user/registrymodifications.xcu
if [ ! -e "$office" ]; then
  mkdir -p "$(dirname "$office")"
  version="$(libreoffice --version | grep -oE '[0-9]+\.[0-9]+' | head -1)"
  cat > "$office" <<X
<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Setup/Product"><prop oor:name="ooSetupLastVersion" oor:op="fuse"><value>$version</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Misc"><prop oor:name="FirstRun" oor:op="fuse"><value>false</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Misc"><prop oor:name="ShowTipOfTheDay" oor:op="fuse"><value>false</value></prop></item>
</oor:items>
X
fi
cat > .config/mimeapps.list <<'X'
[Default Applications]
x-scheme-handler/http=maxelle-browser.desktop
x-scheme-handler/https=maxelle-browser.desktop
text/html=maxelle-browser.desktop
X
{
  cat "$here/tint2rc"
  echo "launcher_item_app = $HOME/.local/share/applications/maxelle-browser.desktop"
  for name in thunar org.xfce.mousepad libreoffice-writer libreoffice-calc libreoffice-impress atril galculator; do
    [ -f "/usr/share/applications/$name.desktop" ] && echo "launcher_item_app = /usr/share/applications/$name.desktop"
  done
} > .config/tint2/tint2rc

{
  setxkbmap pl
  gsettings set org.gnome.desktop.interface toolkit-accessibility true
  gsettings set org.gnome.desktop.interface color-scheme prefer-dark
  gsettings set org.gnome.desktop.interface icon-theme Papirus-Dark
  /usr/libexec/at-spi-bus-launcher --launch-immediately &
  xsetroot -cursor_name left_ptr
  xfwm4 &
  # The window manager takes over the background when it starts.
  for _ in $(seq 40); do xprop -root _NET_SUPPORTING_WM_CHECK | grep -q 0x && break; sleep 0.05; done
  sleep 0.3
  hsetroot -cover "$here/wallpaper.jpg"
  tint2 &
} < /dev/null > "$XDG_RUNTIME_DIR/desktop.log" 2>&1

while :; do
  python3 "$here/helper.py" 2>> "$XDG_RUNTIME_DIR/helper.log"
  sleep 1
done
