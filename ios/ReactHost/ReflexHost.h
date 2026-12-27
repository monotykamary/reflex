#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN
@interface ReflexRootView : UIView
@property (nonatomic, copy, nullable) void (^onAction)(NSString *);
- (instancetype)initWithSnapshot:(NSString *)snapshot animate:(BOOL)animate;
- (void)updateSnapshot:(NSString *)snapshot;
- (void)setContentHidden:(BOOL)hidden;
@end
NS_ASSUME_NONNULL_END
