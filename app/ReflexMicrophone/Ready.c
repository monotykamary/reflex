// Run on the desktop host before selecting a device. A driver on disk
// may not yet be loaded by coreaudiod.
#include <CoreAudio/CoreAudio.h>
#include <CoreFoundation/CoreFoundation.h>

int main(void) {
    AudioObjectPropertyAddress address = {
        kAudioHardwarePropertyTranslateUIDToDevice,
        kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain
    };
    CFStringRef uid = CFSTR("dev.reflex.app.microphone.device");
    AudioDeviceID device = kAudioObjectUnknown;
    UInt32 size = sizeof(device);
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, sizeof(uid),
                                   &uid, &size, &device) || device == kAudioObjectUnknown) return 1;
    address.mSelector = kAudioDevicePropertyStreams;
    address.mScope = kAudioObjectPropertyScopeOutput;
    return AudioObjectGetPropertyDataSize(device, &address, 0, NULL, &size) || !size;
}
