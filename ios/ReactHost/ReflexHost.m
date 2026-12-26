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

- (instancetype)initWithSnapshot:(NSString *)snapshot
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
        _root.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
        _root.frame = self.bounds;
        [self addSubview:_root];
    }
    return self;
}

- (void)updateSnapshot:(NSString *)snapshot
{
    _root.appProperties = @{@"snapshot": snapshot};
}

- (void)dealloc { [_bridge invalidate]; }
@end
