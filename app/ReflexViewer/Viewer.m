// A process-scoped display lease. Only this helper creates or mirrors a display.
// WindowServer reverts app-only configurations when the helper exits, including
// a crash or SIGKILL. Never save a display arrangement to the login session.
#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#include <signal.h>
#include <unistd.h>

// CGVirtualDisplay is not public SDK API. Look up every class at runtime and
// check the methods we use. No private symbols are linked into Reflex.
@protocol ViewerDisplay
- (instancetype)initWithDescriptor:(id)descriptor;
- (BOOL)applySettings:(id)settings;
- (CGDirectDisplayID)displayID;
@end
@protocol ViewerMode
- (instancetype)initWithWidth:(uint32_t)width height:(uint32_t)height refreshRate:(double)rate;
@end

static BOOL supports(Class type, NSArray<NSString *> *names) {
    if (!type) return NO;
    for (NSString *name in names)
        if (![type instancesRespondToSelector:NSSelectorFromString(name)]) return NO;
    return YES;
}

static BOOL canCreate(void) {
    return supports(NSClassFromString(@"CGVirtualDisplay"),
                    @[@"initWithDescriptor:", @"applySettings:", @"displayID"]) &&
        supports(NSClassFromString(@"CGVirtualDisplayDescriptor"),
                 @[@"setName:", @"setVendorID:", @"setProductID:", @"setSerialNum:",
                   @"setMaxPixelsWide:", @"setMaxPixelsHigh:", @"setSizeInMillimeters:",
                   @"setQueue:"]) &&
        supports(NSClassFromString(@"CGVirtualDisplayMode"), @[@"initWithWidth:height:refreshRate:"]) &&
        supports(NSClassFromString(@"CGVirtualDisplaySettings"), @[@"setHiDPI:", @"setModes:"]);
}

static NSArray<NSValue *> *sizes(void) {
    NSMutableArray *list = [NSMutableArray array];
    void (^add)(int,int) = ^(int width, int height) {
        [list addObject:[NSValue valueWithSize:NSMakeSize(width, height)]];
    };
    add(1920, 1080);
    add(1280, 720);
    add(1440, 900);
    add(800, 800);
    for (NSNumber *edge in @[@880, @1000, @1066, @1132, @1200, @1218, @1280, @1422,
                             @1480, @1600, @1680, @1732, @1778]) {
        add(800, edge.intValue);
        add(edge.intValue, 800);
    }
    return list;
}

static id<ViewerDisplay> createViewer(void) {
    if (!canCreate()) return nil;
    id descriptor = [NSClassFromString(@"CGVirtualDisplayDescriptor") new];
    [descriptor setValuesForKeysWithDictionary:@{
        @"name": @"Reflex Viewer", @"vendorID": @0x5258, @"productID": @1,
        @"serialNum": @(arc4random_uniform(UINT32_MAX - 1) + 1),
        @"maxPixelsWide": @3840, @"maxPixelsHigh": @3556,
        @"sizeInMillimeters": [NSValue valueWithSize:NSMakeSize(338, 190)],
        @"queue": dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0)
    }];
    NSMutableArray *modes = [NSMutableArray array];
    for (NSValue *value in sizes()) {
        NSSize size = value.sizeValue;
        id<ViewerMode> mode = [NSClassFromString(@"CGVirtualDisplayMode") alloc];
        id configured = [mode initWithWidth:(uint32_t)size.width height:(uint32_t)size.height
                                refreshRate:60];
        if (!configured) return nil;
        [modes addObject:configured];
    }
    id settings = [NSClassFromString(@"CGVirtualDisplaySettings") new];
    [settings setValuesForKeysWithDictionary:@{@"hiDPI": @1, @"modes": modes}];
    id<ViewerDisplay> display = [NSClassFromString(@"CGVirtualDisplay") alloc];
    display = [display initWithDescriptor:descriptor];
    return [display applySettings:settings] ? display : nil;
}

// Refuse to disturb an existing mirror, headless Mac, clamshell, external
// desktop or multi-monitor arrangement. An optional second display must be
// the exact screen just connected for this launch.
static BOOL eligible(CGDirectDisplayID panel, CGDirectDisplayID source) {
    uint32_t count = 0;
    CGDirectDisplayID ids[3];
    if (!panel || panel == source || !CGDisplayIsBuiltin(panel) ||
        !CGDisplayIsActive(panel) || CGDisplayIsAsleep(panel) ||
        CGDisplayIsInMirrorSet(panel) || CGMainDisplayID() != panel ||
        CGGetOnlineDisplayList(3, ids, &count) != kCGErrorSuccess ||
        count != (source ? 2 : 1)) return NO;
    for (uint32_t i = 0; i < count; i++)
        if (ids[i] != panel && ids[i] != source) return NO;
    return !source || (CGDisplayIsActive(source) && !CGDisplayIsInMirrorSet(source));
}

// A failed query, sleeping display or existing virtual screen is not an
// empty desktop. Only create a standalone source in a logged-in GUI session.
static BOOL standalone(CGDirectDisplayID source) {
    uint32_t online = 0, active = 0;
    uint32_t expected = source ? 1 : 0;
    if (CGMainDisplayID() != source ||
        CGGetOnlineDisplayList(0, NULL, &online) != kCGErrorSuccess || online != expected ||
        CGGetActiveDisplayList(0, NULL, &active) != kCGErrorSuccess || active != expected)
        return NO;
    NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
    return [session[(__bridge NSString *)kCGSessionOnConsoleKey] boolValue] &&
        [session[(__bridge NSString *)kCGSessionLoginDoneKey] boolValue] &&
        (!source || (CGDisplayIsActive(source) && !CGDisplayIsInMirrorSet(source)));
}

// Use the same refresh-rate and backing-scale constraints as Voxl.
static BOOL offersPortrait(CGDirectDisplayID display) {
    CGDisplayModeRef current = CGDisplayCopyDisplayMode(display);
    if (!current) return NO;
    BOOL retina = CGDisplayModeGetPixelWidth(current) > CGDisplayModeGetWidth(current);
    double rate = CGDisplayModeGetRefreshRate(current);
    CGDisplayModeRelease(current);
    NSDictionary *options = @{(__bridge NSString *)kCGDisplayShowDuplicateLowResolutionModes: @YES};
    NSArray *modes = CFBridgingRelease(CGDisplayCopyAllDisplayModes(display, (__bridge CFDictionaryRef)options));
    for (id value in modes) {
        CGDisplayModeRef mode = (__bridge CGDisplayModeRef)value;
        size_t width = CGDisplayModeGetWidth(mode);
        if (CGDisplayModeIsUsableForDesktopGUI(mode) && CGDisplayModeGetHeight(mode) > width &&
            (CGDisplayModeGetPixelWidth(mode) > width) == retina &&
            fabs(CGDisplayModeGetRefreshRate(mode) - rate) <= 0.5) return YES;
    }
    return NO;
}

static BOOL mirror(CGDirectDisplayID panel, CGDirectDisplayID source) {
    CGDisplayConfigRef config = NULL;
    if (CGBeginDisplayConfiguration(&config) != kCGErrorSuccess) return NO;
    if (CGConfigureDisplayMirrorOfDisplay(config, panel, source) != kCGErrorSuccess) {
        CGCancelDisplayConfiguration(config);
        return NO;
    }
    return CGCompleteDisplayConfiguration(config, kCGConfigureForAppOnly) == kCGErrorSuccess;
}

static BOOL waitUntil(BOOL (^ready)(void)) {
    for (int i = 0; i < 24; i++) {
        if (ready()) return YES;
        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.05, false);
    }
    return NO;
}

// The creating process can retain WindowServer's pre-attachment mode cache.
// Query the same fresh process view that Voxl will use before announcing success.
static BOOL verify(CGDirectDisplayID panel, CGDirectDisplayID source) {
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:NSProcessInfo.processInfo.arguments.firstObject];
    task.arguments = @[@"--verify", @(panel).stringValue, @(source).stringValue];
    if (![task launchAndReturnError:NULL]) return NO;
    [task waitUntilExit];
    return task.terminationStatus == 0;
}

static int run(pid_t parent, CGDirectDisplayID selected) {
    CGDirectDisplayID panel = CGMainDisplayID();
    if (parent <= 1 || getppid() != parent) return 1;
    if (panel) {
        if (!eligible(panel, selected) || (!selected && offersPortrait(panel))) return 1;
    } else if (selected || !standalone(0)) {
        return 1;
    }
    // Hold a strong reference for the entire lease, even after the final ID lookup.
    __attribute__((objc_precise_lifetime)) id<ViewerDisplay> viewer = selected ? nil : createViewer();
    CGDirectDisplayID source = selected ?: viewer.displayID;
    if (!source || getppid() != parent) return 1;
    if (panel) {
        if (!waitUntil(^BOOL{ return eligible(panel, source); }) ||
            getppid() != parent || !mirror(panel, source)) return 1;
    }
    if (!verify(panel, source)) return 1;
    printf("%u\n", source);
    fflush(stdout);
    while (getppid() == parent) sleep(1);
    return 0;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        @try {
            if (argc == 2 && !strcmp(argv[1], "--check")) {
                printf("virtual=%d eligible=%d headless=%d\n",
                       canCreate(), eligible(CGMainDisplayID(), 0), standalone(0));
                return 0;
            }
            if (argc == 2 && !strcmp(argv[1], "--modes")) {
                for (NSValue *value in sizes())
                    printf("%.0fx%.0f\n", value.sizeValue.width, value.sizeValue.height);
                return 0;
            }
            if (argc == 4 && !strcmp(argv[1], "--verify")) {
                CGDirectDisplayID panel = (uint32_t)strtoul(argv[2], NULL, 10);
                CGDirectDisplayID source = (uint32_t)strtoul(argv[3], NULL, 10);
                return waitUntil(^BOOL{
                    if (!panel) return standalone(source) && offersPortrait(source);
                    return CGDisplayMirrorsDisplay(panel) == source && CGDisplayIsActive(source) &&
                        CGMainDisplayID() == source && offersPortrait(source);
                }) ? 0 : 1;
            }
            if (argc != 4 || strcmp(argv[1], "--hold")) return 2;
            return run(atoi(argv[2]), (uint32_t)strtoul(argv[3], NULL, 10));
        } @catch (NSException *exception) {
            fprintf(stderr, "Reflex viewer unavailable: %s\n", exception.name.UTF8String);
            return 1;
        }
    }
}
