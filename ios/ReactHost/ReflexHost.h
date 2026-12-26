#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN
@interface ReflexRootView : UIView
@property (nonatomic, copy, nullable) void (^onAction)(NSString *);
- (instancetype)initWithSnapshot:(NSString *)snapshot;
- (void)updateSnapshot:(NSString *)snapshot;
@end
NS_ASSUME_NONNULL_END
