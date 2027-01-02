// Sanal ikinci ekran: süreç yaşadıkça bağlı kalıyor. CoreGraphics'in belgelenmemiş sınıfları
// (Chromium'un kendi sınamalarında kullandığı yol); yalnız sınama makinesinde.
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>

@interface VirtualMode : NSObject
- (instancetype)initWithWidth:(unsigned int)w height:(unsigned int)h refreshRate:(double)r;
@end
@interface VirtualSettings : NSObject
@property(retain, nonatomic) NSArray *modes;
@property(nonatomic) unsigned int hiDPI;
@end
@interface VirtualDescriptor : NSObject
@property(retain, nonatomic) dispatch_queue_t queue;
@property(retain, nonatomic) NSString *name;
@property(nonatomic) unsigned int maxPixelsWide;
@property(nonatomic) unsigned int maxPixelsHigh;
@property(nonatomic) CGSize sizeInMillimeters;
@property(nonatomic) unsigned int productID;
@property(nonatomic) unsigned int vendorID;
@property(nonatomic) unsigned int serialNum;
@end
@interface VirtualDisplay : NSObject
@property(readonly, nonatomic) unsigned int displayID;
- (instancetype)initWithDescriptor:(id)d;
- (BOOL)applySettings:(id)s;
@end

int main(void) {
    @autoreleasepool {
        Class descriptorClass = NSClassFromString(@"CGVirtualDisplayDescriptor");
        Class displayClass = NSClassFromString(@"CGVirtualDisplay");
        Class settingsClass = NSClassFromString(@"CGVirtualDisplaySettings");
        Class modeClass = NSClassFromString(@"CGVirtualDisplayMode");
        if (!descriptorClass || !displayClass || !settingsClass || !modeClass) {
            printf("sanal ekran sınıfları bu macOS'ta yok\n");
            return 1;
        }
        VirtualDescriptor *descriptor = (VirtualDescriptor *)[[descriptorClass alloc] init];
        descriptor.queue = dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0);
        descriptor.name = @"Retina";
        descriptor.maxPixelsWide = 2880;
        descriptor.maxPixelsHigh = 1800;
        descriptor.sizeInMillimeters = CGSizeMake(340, 212);
        descriptor.productID = 0x1234;
        descriptor.vendorID = 0x3456;
        descriptor.serialNum = 0x0002;
        VirtualDisplay *display = [(VirtualDisplay *)[displayClass alloc] initWithDescriptor:descriptor];
        VirtualSettings *settings = (VirtualSettings *)[[settingsClass alloc] init];
        settings.hiDPI = 1;
        settings.modes = @[ [(VirtualMode *)[modeClass alloc] initWithWidth:1440 height:900 refreshRate:60] ];
        BOOL ok = display != nil && [display applySettings:settings];
        printf("sahte Retina ekran: id=%u ok=%d\n", display.displayID, ok);
        fflush(stdout);
        if (!ok) return 2;
        [[NSRunLoop mainRunLoop] addPort:[NSMachPort port] forMode:NSDefaultRunLoopMode];
        [[NSRunLoop mainRunLoop] run];
    }
    return 0;
}
