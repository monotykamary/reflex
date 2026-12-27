#import "ReflexHost.h"
#import <React/RCTBridge.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTRootView.h>

// One module per host keeps actions scoped to the correct window and screen.
@interface ReflexHost : NSObject <RCTBridgeModule>
@property (nonatomic, weak) ReflexRootView *view;
@end

@implementation ReflexHost
+ (NSString *)moduleName { return @"ReflexHost"; }
+ (BOOL)requiresMainQueueSetup { return YES; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }
RCT_EXPORT_METHOD(dispatch:(NSString *)action)
{
    ReflexRootView *view = self.view;
    if (view.onAction) view.onAction(action);
}
@end

@implementation ReflexRootView {
    RCTBridge *_bridge;
    RCTRootView *_root;
}

- (instancetype)initWithSnapshot:(NSString *)snapshot animate:(BOOL)animate
{
    if ((self = [super initWithFrame:CGRectZero])) {
        ReflexHost *host = [ReflexHost new];
        host.view = self;
        NSURL *url = [NSBundle.mainBundle URLForResource:@"main" withExtension:@"jsbundle"];
        _bridge = [[RCTBridge alloc] initWithBundleURL:url moduleProvider:^NSArray *{
            return @[host];
        } launchOptions:nil];
        _root = [[RCTRootView alloc] initWithBridge:_bridge moduleName:@"ReflexMobile"
                                 initialProperties:@{@"snapshot": snapshot}];
        // RCTRootView defaults to white while the bridge starts. Let the host
        // canvas show through and animate only the first mounted content.
        _root.backgroundColor = UIColor.clearColor;
        _root.opaque = NO;
        if (animate) {
            _root.alpha = 0;
            [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(contentReady:)
                                                      name:RCTContentDidAppearNotification object:_root];
        }
        _root.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
        _root.frame = self.bounds;
        [self addSubview:_root];
    }
    return self;
}

- (void)contentReady:(NSNotification *)notification
{
    [NSNotificationCenter.defaultCenter removeObserver:self name:notification.name object:_root];
    [UIView animateWithDuration:UIAccessibilityIsReduceMotionEnabled() ? 0 : 0.14
                          delay:0 options:UIViewAnimationOptionAllowUserInteraction | UIViewAnimationOptionCurveEaseOut
                     animations:^{ self->_root.alpha = 1; } completion:nil];
}

- (void)updateSnapshot:(NSString *)snapshot
{
    _root.appProperties = @{@"snapshot": snapshot};
}

// Keep the mounted JS tree and bridge while removing hidden navigation
// controls from UIKit's accessibility and hit-testing hierarchies.
- (void)setContentHidden:(BOOL)hidden
{
    if (hidden) {
        [_root removeFromSuperview];
    } else if (!_root.superview) {
        _root.frame = self.bounds;
        [self addSubview:_root];
    }
}

- (void)dealloc { [_bridge invalidate]; }
@end
