import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

// At most 10 AI questions an hour for each member.
export const ratelimit = new Ratelimit({ redis: Redis.fromEnv(), limiter: Ratelimit.slidingWindow(10, "1 h") });
