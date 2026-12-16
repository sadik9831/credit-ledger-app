import { useEffect, useState } from 'react';
import { Image, StyleSheet, View, type ImageLoadEvent, type LayoutChangeEvent } from 'react-native';
import { GestureDetector, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

const MAX_SCALE = 5;
const DOUBLE_TAP_SCALE = 2.5;

type Size = { w: number; h: number };

/**
 * A photo you can zoom: pinch with two fingers (it zooms where the fingers are), drag with one
 * finger when zoomed, double-tap to zoom in / back out. Must be inside a GestureHandlerRootView
 * (a Modal needs its own).
 */
export function ZoomableImage({ uri }: { uri: string }) {
  const [box, setBox] = useState<Size>({ w: 0, h: 0 });
  const [natural, setNatural] = useState<Size | null>(null);

  // The photo as shown ("contain": the whole photo fits the box)
  const fit = natural && box.w > 0 && box.h > 0 ? Math.min(box.w / natural.w, box.h / natural.h) : 1;
  const shown = natural ? { w: natural.w * fit, h: natural.h * fit } : box;

  const scale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  // Where a pinch / drag started
  const startScale = useSharedValue(1);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const focalX = useSharedValue(0);
  const focalY = useSharedValue(0);
  // Sizes for the worklets
  const boxSize = useSharedValue<Size>({ w: 0, h: 0 });
  const photoSize = useSharedValue<Size>({ w: 0, h: 0 });
  useEffect(() => {
    boxSize.set({ w: box.w, h: box.h });
    photoSize.set({ w: shown.w, h: shown.h });
  }, [boxSize, photoSize, box.w, box.h, shown.w, shown.h]);

  /** How far the zoomed photo may move each way before its edge leaves the screen edge. */
  const limit = (s: number, axis: 'w' | 'h') => {
    'worklet';
    return Math.max(0, (photoSize.get()[axis] * s - boxSize.get()[axis]) / 2);
  };
  const clamp = (v: number, max: number) => {
    'worklet';
    return Math.min(max, Math.max(-max, v));
  };
  /** After a pinch / drag: back inside the limits (and not smaller than the screen). */
  const settle = () => {
    'worklet';
    const s = Math.min(MAX_SCALE, Math.max(1, scale.get()));
    scale.set(withTiming(s));
    x.set(withTiming(s === 1 ? 0 : clamp(x.get(), limit(s, 'w'))));
    y.set(withTiming(s === 1 ? 0 : clamp(y.get(), limit(s, 'h'))));
  };

  const pinch = usePinchGesture({
    onActivate: (e) => {
      'worklet';
      startScale.set(scale.get());
      startX.set(x.get());
      startY.set(y.get());
      // From the middle of the box
      focalX.set(e.focalX - boxSize.get().w / 2);
      focalY.set(e.focalY - boxSize.get().h / 2);
    },
    onUpdate: (e) => {
      'worklet';
      const s = Math.min(MAX_SCALE * 1.2, Math.max(0.8, startScale.get() * e.scale));
      // The spot under the fingers stays under the fingers
      const k = s / startScale.get();
      x.set(focalX.get() - k * (focalX.get() - startX.get()));
      y.set(focalY.get() - k * (focalY.get() - startY.get()));
      scale.set(s);
    },
    onDeactivate: () => {
      'worklet';
      settle();
    },
  });

  const pan = usePanGesture({
    maxPointers: 1,
    onActivate: () => {
      'worklet';
      startX.set(x.get());
      startY.set(y.get());
    },
    onUpdate: (e) => {
      'worklet';
      const s = scale.get();
      x.set(clamp(startX.get() + e.translationX, limit(s, 'w')));
      y.set(clamp(startY.get() + e.translationY, limit(s, 'h')));
    },
    onDeactivate: () => {
      'worklet';
      settle();
    },
  });

  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    onActivate: (e) => {
      'worklet';
      if (scale.get() > 1.01) {
        scale.set(withTiming(1));
        x.set(withTiming(0));
        y.set(withTiming(0));
        return;
      }
      // Zoom in on the tapped spot
      const s = DOUBLE_TAP_SCALE;
      const tx = e.x - boxSize.get().w / 2;
      const ty = e.y - boxSize.get().h / 2;
      scale.set(withTiming(s));
      x.set(withTiming(clamp(-tx * (s - 1), limit(s, 'w'))));
      y.set(withTiming(clamp(-ty * (s - 1), limit(s, 'h'))));
    },
  });

  const gesture = useSimultaneousGestures(pinch, pan, doubleTap);

  const moved = useAnimatedStyle(() => ({
    transform: [{ translateX: x.get() }, { translateY: y.get() }, { scale: scale.get() }],
  }));

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setBox({ w: width, h: height });
  };
  // The photo's own size (the web's load event has none: asked for separately too)
  const onLoad = (e: ImageLoadEvent) => {
    const source = e?.nativeEvent?.source;
    if (source && source.width > 0 && source.height > 0) setNatural({ w: source.width, h: source.height });
  };
  useEffect(() => {
    if (!uri) return;
    let alive = true;
    Image.getSize(
      uri,
      (width, height) => {
        if (alive && width > 0 && height > 0) setNatural({ w: width, h: height });
      },
      () => {}
    );
    return () => {
      alive = false;
    };
  }, [uri]);

  return (
    <GestureDetector gesture={gesture}>
      <View style={styles.box} onLayout={onLayout} collapsable={false}>
        <Animated.View style={[StyleSheet.absoluteFill, moved]}>
          <Image source={{ uri }} style={styles.image} resizeMode="contain" onLoad={onLoad} accessibilityLabel="Bill photo" />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  box: { flex: 1, overflow: 'hidden' },
  image: { width: '100%', height: '100%' },
});
