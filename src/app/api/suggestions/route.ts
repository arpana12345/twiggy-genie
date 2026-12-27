// GET /api/suggestions: ideas for an empty chat - the user's usual (past orders), the time of day, the weather.
import { withUser } from "@/lib/api";
import { getUsuals, mealSuggestions } from "@/lib/services/preferences";
import { weatherIdea, weatherIn } from "@/lib/services/weather";

export async function GET(req: Request) {
  return withUser(req, async (user) => {
    const [usuals, meal, now] = await Promise.all([getUsuals(user), mealSuggestions(user), weatherIn(user.city)]);
    return { usuals, ...meal, weather: await weatherIdea(user, now, meal.ideas) };
  });
}
