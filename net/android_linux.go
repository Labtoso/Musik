//go:build linux

package main

// Inside the Android app this runs as a plain Linux program (like the offline server): Android
// hides the network interfaces and DNS settings from apps, this fills them in.
import _ "tailscale.com/feature/androidbin"
