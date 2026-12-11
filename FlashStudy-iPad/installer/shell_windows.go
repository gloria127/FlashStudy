package main

import (
	"os/exec"
	"syscall"
	"unsafe"
)

func openBrowser(address string) error {
	command := exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", address)
	command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return command.Start()
}

func showError(message string) {
	library := syscall.NewLazyDLL("user32.dll")
	dialog := library.NewProc("MessageBoxW")
	caption, _ := syscall.UTF16PtrFromString("FlashStudy для iPad")
	content, _ := syscall.UTF16PtrFromString(message)
	dialog.Call(0, uintptr(unsafe.Pointer(content)), uintptr(unsafe.Pointer(caption)), 0x10)
}
