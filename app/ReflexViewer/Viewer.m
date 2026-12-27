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

static id<ViewerDisplay> createViewer(double refresh) {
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
                                refreshRate:refresh];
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

// Voxl commits to its startup backing scale and refresh rate. A 4K
// capture budget admits 1920×1080 points at 2× plus the phone/tablet modes.
typedef struct {
    size_t w, h, pixelsWide, pixelsHigh;
    double rate;
} Geometry;

static Geometry geometry(CGDisplayModeRef mode) {
    return (Geometry){CGDisplayModeGetWidth(mode), CGDisplayModeGetHeight(mode),
                      CGDisplayModeGetPixelWidth(mode), CGDisplayModeGetPixelHeight(mode),
                      CGDisplayModeGetRefreshRate(mode)};
}

static Geometry currentMode(CGDirectDisplayID display) {
    CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display);
    if (!mode) return (Geometry){0};
    Geometry result = geometry(mode);
    CGDisplayModeRelease(mode);
    return result;
}

static BOOL fullResolution(Geometry mode) {
    return mode.w && mode.h && mode.pixelsWide == 2 * mode.w && mode.pixelsHigh == 2 * mode.h &&
        mode.pixelsWide * mode.pixelsHigh <= 3840 * 2160;
}

static NSArray *allModes(CGDirectDisplayID display) {
    NSDictionary *options = @{(__bridge NSString *)kCGDisplayShowDuplicateLowResolutionModes: @YES};
    return CFBridgingRelease(CGDisplayCopyAllDisplayModes(display, (__bridge CFDictionaryRef)options));
}

static BOOL offersPortrait(CGDirectDisplayID display) {
    Geometry current = currentMode(display);
    if (!fullResolution(current)) return NO;
    for (id value in allModes(display)) {
        CGDisplayModeRef mode = (__bridge CGDisplayModeRef)value;
        Geometry size = geometry(mode);
        if (CGDisplayModeIsUsableForDesktopGUI(mode) && size.h > size.w &&
            fullResolution(size) && fabs(size.rate - current.rate) <= 0.5) return YES;
    }
    return NO;
}

static double modeCost(Geometry original, Geometry option) {
    if (!original.w || !original.h || !fullResolution(option) ||
        fabs(original.rate - option.rate) > 0.5) return INFINITY;
    double x = (double)option.w / original.w, y = (double)option.h / original.h;
    // Do not replace an external display's native shape with a stretched mode.
    if (fabs(x / y - 1) > 0.02) return INFINITY;
    return fabs(log(x * y)) + 4 * fabs(log(x / y));
}

static BOOL enableHiDPI(CGDirectDisplayID display) {
    if (!display || !CGDisplayIsActive(display) || CGDisplayIsAsleep(display) ||
        CGDisplayIsInMirrorSet(display)) return NO;
    Geometry original = currentMode(display);
    if (fullResolution(original)) return NO;
    NSArray *modes = allModes(display);
    id best = nil;
    double cost = INFINITY;
    for (id value in modes) {
        CGDisplayModeRef mode = (__bridge CGDisplayModeRef)value;
        if (!CGDisplayModeIsUsableForDesktopGUI(mode)) continue;
        double candidate = modeCost(original, geometry(mode));
        if (candidate < cost) {
            best = value;
            cost = candidate;
        }
    }
    if (!best) return NO;
    CGDisplayConfigRef config = NULL;
    if (CGBeginDisplayConfiguration(&config) != kCGErrorSuccess) return NO;
    if (CGConfigureDisplayWithDisplayMode(config, display, (__bridge CGDisplayModeRef)best, NULL) != kCGErrorSuccess) {
        CGCancelDisplayConfiguration(config);
        return NO;
    }
    return CGCompleteDisplayConfiguration(config, kCGConfigureForAppOnly) == kCGErrorSuccess;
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

static int hold(pid_t parent, CGDirectDisplayID source) {
    if (getppid() != parent) return 1;
    printf("%u\n", source);
    fflush(stdout);
    while (getppid() == parent) sleep(1);
    return 0;
}

static int run(pid_t parent, CGDirectDisplayID selected, BOOL modeOnly, int fps) {
    CGDirectDisplayID panel = CGMainDisplayID();
    if (parent <= 1 || getppid() != parent) return 1;
    if (modeOnly) {
        CGDirectDisplayID source = selected ?: panel;
        if (!enableHiDPI(source) ||
            !waitUntil(^BOOL{ return fullResolution(currentMode(source)); })) return 1;
        return hold(parent, source);
    }
    if (panel) {
        if (!eligible(panel, selected) || (!selected && offersPortrait(panel))) return 1;
    } else if (selected || !standalone(0)) {
        return 1;
    }
    // Hold a strong reference for the entire lease, even after the final ID lookup.
    double refresh = fps >= 120 || (panel && currentMode(panel).rate >= 119.5) ? 120 : 60;
    __attribute__((objc_precise_lifetime)) id<ViewerDisplay> viewer = selected ? nil : createViewer(refresh);
    if (selected) enableHiDPI(selected);
    CGDirectDisplayID source = selected ?: viewer.displayID;
    if (!source || getppid() != parent) return 1;
    if (panel) {
        if (!waitUntil(^BOOL{ return eligible(panel, source); }) ||
            getppid() != parent || !mirror(panel, source)) return 1;
    }
    if (!verify(panel, source)) return 1;
    return hold(parent, source);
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
            if (argc != 5 || (strcmp(argv[1], "--hold") && strcmp(argv[1], "--hidpi"))) return 2;
            return run(atoi(argv[2]), (uint32_t)strtoul(argv[3], NULL, 10),
                       !strcmp(argv[1], "--hidpi"), atoi(argv[4]));
        } @catch (NSException *exception) {
            fprintf(stderr, "Reflex viewer unavailable: %s\n", exception.name.UTF8String);
            return 1;
        }
    }
}
