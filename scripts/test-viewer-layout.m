// Simulate WindowServer arrangements. No display is connected or changed.
#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#include <assert.h>

static CGDirectDisplayID mainID, builtIn, target;
static uint32_t activeCount, onlineCount;
static BOOL mirrored, asleep, console = YES, loginDone = YES, queryError;
static CFDictionaryRef mockSession(void) {
    return CFBridgingRetain(@{(__bridge NSString *)kCGSessionOnConsoleKey: @(console),
                              (__bridge NSString *)kCGSessionLoginDoneKey: @(loginDone)});
}
static CGError list(CGDirectDisplayID *ids, uint32_t *count, uint32_t size) {
    if (queryError) return kCGErrorFailure;
    if (ids) { ids[0] = mainID; ids[1] = target; }
    *count = size;
    return kCGErrorSuccess;
}

#define CGMainDisplayID() mainID
#define CGSessionCopyCurrentDictionary() mockSession()
#define CGGetOnlineDisplayList(max, ids, count) list(ids, count, onlineCount)
#define CGGetActiveDisplayList(max, ids, count) list(ids, count, activeCount)
#define CGDisplayIsBuiltin(id) ((id) == builtIn)
#define CGDisplayIsInMirrorSet(id) mirrored
#define CGDisplayIsActive(id) (activeCount > 0)
#define CGDisplayIsAsleep(id) asleep
#define main viewerMain
#include "../app/ReflexViewer/Viewer.m"
#undef main

int main(void) {
    @autoreleasepool {
        assert(standalone(0) && !eligible(0, 0));
        queryError = YES;
        assert(!standalone(0));
        queryError = NO;
        loginDone = NO;
        assert(!standalone(0));
        loginDone = YES;
        console = NO;
        assert(!standalone(0));
        console = YES;
        onlineCount = 1;
        assert(!standalone(0));
        activeCount = 1;
        mainID = 40;
        assert(!standalone(0) && !eligible(mainID, 0));
        assert(standalone(40) && !standalone(42));
        onlineCount = 2;
        assert(!standalone(40));
        onlineCount = 1;
        builtIn = mainID;
        assert(eligible(mainID, 0));
        mirrored = YES;
        assert(!eligible(mainID, 0));
        mirrored = NO;
        asleep = YES;
        assert(!eligible(mainID, 0));
        asleep = NO;
        onlineCount = activeCount = 2;
        target = 52;
        assert(!eligible(mainID, 0) && !eligible(mainID, 51) && eligible(mainID, 52));
        onlineCount = activeCount = 3;
        assert(!eligible(mainID, 52));
    }
}
