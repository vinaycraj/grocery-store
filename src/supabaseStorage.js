import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

export const supabase = createClient(
  supabaseUrl,
  supabaseKey
);

const storage = {
  async get(key) {
    const { data, error } = await supabase
      .from("store_data")
      .select("value")
      .eq("key", key)
      .maybeSingle();

    if (error) {
      console.error("Supabase GET error:", error);
      throw error;
    }

    if (!data) {
      return {
        value: JSON.stringify([])
      };
    }

    return {
      value: JSON.stringify(data.value)
    };
  },

  async set(key, value) {
    let parsedValue;

    try {
      parsedValue = JSON.parse(value);
    } catch {
      parsedValue = value;
    }

    const { error } = await supabase
      .from("store_data")
      .upsert(
        {
          key,
          value: parsedValue,
          updated_at: new Date().toISOString()
        },
        {
          onConflict: "key"
        }
      );

    if (error) {
      console.error("Supabase SET error:", error);
      return false;
    }

    return true;
  }
};

window.storage = storage;