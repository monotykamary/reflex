// Suppress physical playback while Voxl captures the system mix via
// ScreenCaptureKit. No volume, mute bit or default device is changed.
#import <Foundation/Foundation.h>
#import <CoreAudio/CoreAudio.h>
#import <CoreAudio/CATapDescription.h>
#import <CoreAudio/AudioHardwareTapping.h>
#include <poll.h>
#include <unistd.h>

static OSStatus discard(AudioObjectID device, const AudioTimeStamp *now,
                        const AudioBufferList *input, const AudioTimeStamp *inTime,
                        AudioBufferList *output, const AudioTimeStamp *outTime, void *ctx) {
    // The tap must be read to suppress playback. Never copy or retain samples.
    return noErr;
}

int main(void) {
    @autoreleasepool {
        CATapDescription *description = [[CATapDescription alloc] initStereoGlobalTapButExcludeProcesses:@[]];
        description.name = @"Reflex stream audio";
        description.private = YES;
        description.muteBehavior = CATapMutedWhenTapped;
        AudioObjectID tap = 0, device = 0;
        AudioDeviceIOProcID reader = NULL;
        OSStatus status = AudioHardwareCreateProcessTap(description, &tap);
        if (status != noErr) return 1;
        NSDictionary *config = @{
            @kAudioAggregateDeviceNameKey: description.name,
            @kAudioAggregateDeviceUIDKey: NSUUID.UUID.UUIDString,
            @kAudioAggregateDeviceIsPrivateKey: @YES,
            @kAudioAggregateDeviceTapListKey: @[@{@kAudioSubTapUIDKey: description.UUID.UUIDString}],
            @kAudioAggregateDeviceTapAutoStartKey: @YES
        };
        status = AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)config, &device);
        if (status == noErr) {
            status = AudioDeviceCreateIOProcID(device, discard, NULL, &reader);
            if (status == noErr) {
                status = AudioDeviceStart(device, reader);
                if (status == noErr) {
                    puts("ready");
                    fflush(stdout);
                    // EOF releases immediately. Also bound a stranded SSH session.
                    struct pollfd parent = {STDIN_FILENO, POLLIN, 0};
                    char beat;
                    while (poll(&parent, 1, 12000) > 0 && read(STDIN_FILENO, &beat, 1) == 1) {}
                    AudioDeviceStop(device, reader);
                }
                AudioDeviceDestroyIOProcID(device, reader);
            }
            AudioHardwareDestroyAggregateDevice(device);
        }
        AudioHardwareDestroyProcessTap(tap);
        return status == noErr ? 0 : 1;
    }
}
