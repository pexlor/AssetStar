package database

import (
	"os"
	"path/filepath"
	"syscall"
)

// AcquireDataLock 在 Windows 独占打开锁文件，关闭句柄后自动释放目录锁。
func AcquireDataLock(dataDir string) (*os.File, error) {
	if err := os.MkdirAll(dataDir, 0750); err != nil {
		return nil, err
	}
	path := filepath.Join(dataDir, ".assetstar.lock")
	p, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	h, err := syscall.CreateFile(p, syscall.GENERIC_READ|syscall.GENERIC_WRITE, 0, nil, syscall.OPEN_ALWAYS, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(h), path), nil
}
