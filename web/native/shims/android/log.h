// Minimal <android/log.h> shim for the Emscripten/web build.
// The KHG engine sources include the NDK logging header in many translation units;
// on wasm we route those calls to stderr so they land in the browser console.
#ifndef KHG_WEB_ANDROID_LOG_H
#define KHG_WEB_ANDROID_LOG_H

#include <stdarg.h>
#include <stdio.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum android_LogPriority {
    ANDROID_LOG_UNKNOWN = 0,
    ANDROID_LOG_DEFAULT,
    ANDROID_LOG_VERBOSE,
    ANDROID_LOG_DEBUG,
    ANDROID_LOG_INFO,
    ANDROID_LOG_WARN,
    ANDROID_LOG_ERROR,
    ANDROID_LOG_FATAL,
    ANDROID_LOG_SILENT
} android_LogPriority;

static inline int __android_log_print(int prio, const char* tag, const char* fmt, ...) {
    va_list ap;
    int n;
    (void)prio;
    fprintf(stderr, "[%s] ", tag ? tag : "khg");
    va_start(ap, fmt);
    n = vfprintf(stderr, fmt, ap);
    va_end(ap);
    fputc('\n', stderr);
    return n;
}

static inline int __android_log_vprint(int prio, const char* tag, const char* fmt, va_list ap) {
    (void)prio;
    fprintf(stderr, "[%s] ", tag ? tag : "khg");
    return vfprintf(stderr, fmt, ap);
}

static inline int __android_log_write(int prio, const char* tag, const char* text) {
    (void)prio;
    fprintf(stderr, "[%s] %s\n", tag ? tag : "khg", text ? text : "");
    return 0;
}

#ifdef __cplusplus
}
#endif

#endif // KHG_WEB_ANDROID_LOG_H
