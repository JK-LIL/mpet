// Linux arm64 Chromium in Android PRoot. SwiftShader names private JIT pages
// for profiling, but this host denies mprotect(RX) on the memfd. Use the
// anonymous allocation used by Android in SwiftShader's ExecutableMemory.cpp.
// Keep the original RW -> RX transitions. No changes to protection flags.
#define _GNU_SOURCE
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

_Static_assert(sizeof(off_t) == sizeof(off64_t), "Requires 64-bit off_t");

void *mmap64(void *addr, size_t size, int prot, int flags, int fd, off64_t offset) {
    if (fd >= 0 && flags == MAP_PRIVATE && offset == 0 && prot == (PROT_READ | PROT_WRITE)) {
        int saved = errno;
        char path[64];
        const char name[] = "/memfd:swiftshader_jit (deleted)";
        char target[sizeof name];
        snprintf(path, sizeof path, "/proc/self/fd/%d", fd);
        ssize_t n = readlink(path, target, sizeof target);
        if (n == sizeof name - 1 && memcmp(target, name, sizeof name - 1) == 0) {
            flags |= MAP_ANONYMOUS;
            fd = -1;
        }
        errno = saved;
    }
    // On this glibc arm64 target mmap is a separate symbol with the same ABI.
    return mmap(addr, size, prot, flags, fd, offset);
}
