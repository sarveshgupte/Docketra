import React, { cloneElement, useEffect, useMemo, useRef, useState } from 'react';

const EASING_MAP = {
  easeOut: 'cubic-bezier(0, 0, 0.2, 1)',
};

const toTransform = (value = {}) => `translateY(${value.y ?? 0}px) scale(${value.scale ?? 1})`;

const MotionElement = ({
  as: Component = 'div',
  children,
  initial = {},
  animate = {},
  whileInView,
  viewport = {},
  exit = {},
  transition = {},
  __motionState = 'animate',
  style,
  ...props
}) => {
  const elementRef = useRef(null);
  const [inView, setInView] = useState(!whileInView);
  const once = viewport?.once ?? false;
  const easing = Array.isArray(transition.ease)
    ? `cubic-bezier(${transition.ease.join(',')})`
    : EASING_MAP[transition.ease] || 'ease';
  const shouldReduceMotion = useReducedMotion();
  const duration = transition.duration ?? 0.25;
  const delay = transition.delay ?? 0;


  useEffect(() => {
    const target = elementRef.current;
    const isDomNode = Boolean(target) && typeof target === 'object' && typeof target.nodeType === 'number';
    if (!whileInView || !isDomNode || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return undefined;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setInView(true);
          if (once) observer.disconnect();
        } else if (!once) {
          setInView(false);
        }
      },
      { threshold: viewport?.amount ?? 0.1 }
    );

    observer.observe(target);
    return () => observer.disconnect();
  }, [once, viewport?.amount, whileInView]);

  const animateTarget = whileInView !== undefined ? whileInView : animate;

  const stateStyles = {
    initial: {
      opacity: initial.opacity ?? 1,
      transform: toTransform(initial),
    },
    animate: {
      opacity: animateTarget.opacity ?? 1,
      transform: toTransform(animateTarget),
    },
    exit: {
      opacity: exit.opacity ?? 0,
      transform: toTransform(exit),
    },
  };

  const resolved = whileInView && __motionState !== 'exit'
    ? (inView ? stateStyles.animate : stateStyles.initial)
    : (stateStyles[__motionState] || stateStyles.animate);

  return (
    <Component
      ref={elementRef}
      {...props}
      style={{
        ...style,
        ...(shouldReduceMotion ? { opacity: 1, transform: 'none' } : resolved),
        transition: shouldReduceMotion
          ? 'none'
          : `opacity ${duration}s ${easing} ${delay}s, transform ${duration}s ${easing} ${delay}s`,
      }}
    >
      {children}
    </Component>
  );
};

const motionFactoryCache = new Map();

export const motion = new Proxy(
  {},
  {
    get: (_, tagName) => {
      if (!motionFactoryCache.has(tagName)) {
        motionFactoryCache.set(tagName, (props) => <MotionElement as={tagName} {...props} />);
      }
      return motionFactoryCache.get(tagName);
    },
  }
);

export const useReducedMotion = () => {
  const [prefersReduced, setPrefersReduced] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    setPrefersReduced(Boolean(mediaQuery.matches));
    const listener = (e) => setPrefersReduced(Boolean(e.matches));
    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener('change', listener);
      return () => mediaQuery.removeEventListener('change', listener);
    }
    mediaQuery.addListener(listener);
    return () => mediaQuery.removeListener(listener);
  }, []);

  return prefersReduced;
};

/**
 * Minimal AnimatePresence shim supporting null/boolean/empty children and
 * multiple keyed elements without throwing React.Children.only errors.
 */
export const AnimatePresence = ({ children, mode = 'sync' }) => {
  const validChildren = React.Children.toArray(children).filter(React.isValidElement);
  const current = validChildren.length === 1 ? validChildren[0] : null;
  const currentKey = current ? (current.key ?? '__single__') : null;
  const prevRef = useRef({ element: current, key: currentKey });
  const [exiting, setExiting] = useState(null);
  const timeoutRef = useRef(null);

  useEffect(() => () => clearTimeout(timeoutRef.current), []);

  useEffect(() => {
    if (validChildren.length > 1) {
      prevRef.current = { element: null, key: null };
      setExiting(null);
      return;
    }

    const previous = prevRef.current;
    if (previous.element && previous.key !== currentKey) {
      clearTimeout(timeoutRef.current);
      setExiting(previous.element);
      timeoutRef.current = setTimeout(() => {
        setExiting(null);
      }, 260);
    } else if (currentKey && previous.key === currentKey) {
      setExiting(null);
    }

    prevRef.current = { element: current, key: currentKey };
  }, [current, currentKey, validChildren.length]);

  const exitingNode = useMemo(() => {
    if (!exiting || !React.isValidElement(exiting)) return null;
    return cloneElement(exiting, { __motionState: 'exit' });
  }, [exiting]);

  if (validChildren.length > 1) {
    return (
      <>
        {validChildren.map((child, index) =>
          cloneElement(child, {
            key: child.key ?? `motion-child-${index}`,
            __motionState: 'animate',
          })
        )}
      </>
    );
  }

  const enteringNode = current
    ? cloneElement(current, { __motionState: 'animate' })
    : null;

  if (mode === 'wait' && exitingNode) {
    return exitingNode;
  }

  return (
    <>
      {exitingNode}
      {enteringNode}
    </>
  );
};

export const MotionConfig = ({ children }) => <>{children}</>;

export const useMotionValue = (initialValue) => {
  const ref = useRef(initialValue);
  return useMemo(() => ({
    get: () => ref.current,
    set: (v) => { ref.current = v; },
  }), []);
};

export const useTransform = (value, transformer) => {
  return useMemo(() => {
    const val = typeof value?.get === 'function' ? value.get() : value;
    return typeof transformer === 'function' ? transformer(val) : val;
  }, [value, transformer]);
};

export const animate = () => ({
  stop: () => {},
});

