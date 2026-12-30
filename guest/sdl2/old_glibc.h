/* Read before every source file: a library built on a new system shall load on systems from glibc 2.31 on. Functions that only got a new version name are taken under their old one. */
#ifndef _GNU_SOURCE
#define _GNU_SOURCE 1
#endif
#include <features.h>
#undef __GLIBC_USE_C2X_STRTOL
#define __GLIBC_USE_C2X_STRTOL 0
#undef __GLIBC_USE_C23_STRTOL
#define __GLIBC_USE_C23_STRTOL 0
#ifdef __x86_64__
#define OLD(f, i386) __asm__(".symver " #f "," #f "@GLIBC_2.2.5");
#define WGE_STAT_VER 1
#else
#define OLD(f, i386) __asm__(".symver " #f "," #f "@GLIBC_" #i386);
#define WGE_STAT_VER 3
#endif
OLD(dlopen, 2.1) OLD(dlsym, 2.0) OLD(dlclose, 2.0) OLD(dlerror, 2.0)
OLD(pthread_create, 2.1) OLD(pthread_detach, 2.0) OLD(pthread_join, 2.0) OLD(pthread_getspecific, 2.0) OLD(pthread_setspecific, 2.0) OLD(pthread_key_create, 2.0) OLD(pthread_key_delete, 2.0)
OLD(pthread_mutexattr_init, 2.0) OLD(pthread_mutexattr_settype, 2.1) OLD(pthread_mutex_trylock, 2.0) OLD(pthread_sigmask, 2.0) OLD(pthread_attr_setstacksize, 2.1)
OLD(sem_init, 2.1) OLD(sem_destroy, 2.1) OLD(sem_getvalue, 2.1) OLD(sem_post, 2.1) OLD(sem_wait, 2.1) OLD(sem_trywait, 2.1) OLD(sem_timedwait, 2.2)
OLD(acosf, 2.0) OLD(asinf, 2.0) OLD(atan2f, 2.0) OLD(fmod, 2.0) OLD(fmodf, 2.0) OLD(log10f, 2.0) OLD(sqrtf, 2.0)
/* stat was no function of its own before 2.33. */
#include <sys/stat.h>
extern int __xstat(int, const char *, struct stat *);
extern int __fxstat(int, int, struct stat *);
OLD(__xstat, 2.0) OLD(__fxstat, 2.0)
#define stat(path, st) __xstat(WGE_STAT_VER, path, st)
#define fstat(fd, st) __fxstat(WGE_STAT_VER, fd, st)
