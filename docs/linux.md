# Linux

[Back to the README](../README.md)

## Install the package

Maxelle for Linux is a Debian package for 64-bit Debian and Ubuntu. Refresh the package index first, then install the file you downloaded:

```sh
sudo apt update
sudo apt install ./Maxelle-Linux-x64.deb
```

`apt update` avoids a failed install when the local index still points at packages the archive has already replaced.

## Credential store

Signing in, syncing and saved API keys use the credential store of the desktop: Secret Service, usually GNOME Keyring or KWallet. Maxelle keeps those secrets in that store.

If sign-up says the credential store is missing:

1. On GNOME, Xfce and most other desktops, install `gnome-keyring` and unlock the login keyring (it usually unlocks when you sign in).
2. On KDE, install and unlock KWallet.
3. Quit Maxelle, open it again and sign in.

Without an unlocked store, Maxelle still runs on this computer. An account and syncing wait until the store is available. The vault key stays in the system store, because a key written to disk would be readable by anything that can read the home folder.

Headless sessions, some WSL setups and a freshly started keyring daemon often have no unlocked store until you install and unlock one of the programs above.
