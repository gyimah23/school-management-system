import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

interface CreateUserRequest {
  email: string;
  firstName: string;
  lastName?: string;
  role: "admin" | "teacher" | "student" | "parent";
}

serve(async (req) => {
  console.log("Function called with method:", req.method);
  
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const body: CreateUserRequest = await req.json();
    console.log("Request body received:", { email: body.email, firstName: body.firstName, role: body.role });
    const { email, firstName, lastName, role } = body;

    // Validate input
    if (!email || !firstName) {
      console.error("Validation failed: missing email or firstName");
      return new Response(
        JSON.stringify({ error: "Email and firstName are required" }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // Get Clerk API key from environment
    const clerkApiKey = Deno.env.get("CLERK_SECRET_KEY");
    if (!clerkApiKey) {
      console.error("CLERK_SECRET_KEY not configured");
      return new Response(
        JSON.stringify({ error: "CLERK_SECRET_KEY not configured" }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    console.log("CLERK_SECRET_KEY is set, creating user in Clerk...");

    // Create user in Clerk
    const clerkRes = await fetch("https://api.clerk.com/v1/users", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clerkApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email_address: email,
        first_name: firstName,
        last_name: lastName || undefined,
      }),
    });

    console.log("Clerk API response status:", clerkRes.status);

    let clerkData: any = {};
    try {
      const text = await clerkRes.text();
      console.log("Clerk API response text:", text);
      if (text) clerkData = JSON.parse(text);
    } catch (parseErr) {
      console.error("Clerk API JSON parse error:", parseErr);
    }

    if (!clerkRes.ok) {
      console.error("Clerk API error:", clerkData);
      return new Response(
        JSON.stringify({
          error:
            clerkData?.errors?.[0]?.message ||
            clerkData?.message ||
            "Failed to create Clerk user",
          details: clerkData,
        }),
        {
          status: clerkRes.status || 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const clerkUserId = clerkData.id;
    if (!clerkUserId) {
      throw new Error("No user ID returned from Clerk");
    }

    // Insert role mapping in Supabase
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!supabaseUrl || !supabaseServiceKey) {
      console.error("Supabase configuration missing");
      return new Response(
        JSON.stringify({ error: "Supabase configuration missing" }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    const { error: roleError, data: roleData } = await supabase
      .from("user_roles")
      .insert({
        user_id: clerkUserId,
        role: role,
      })
      .select();

    if (roleError) {
      console.error("Error inserting user role:", roleError);
      // Don't fail completely - user was created in Clerk
      console.warn(
        `User created in Clerk but role assignment failed: ${roleError.message}`
      );
    }

    return new Response(
      JSON.stringify({
        id: clerkUserId,
        email: clerkData.email_addresses?.[0]?.email_address || email,
        role: role,
        roleAssigned: !roleError,
        message: roleError
          ? "User created but role assignment failed"
          : "User created successfully",
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (err) {
    console.error("Server error:", err.message);
    return new Response(
      JSON.stringify({ error: err.message || "Internal server error" }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
