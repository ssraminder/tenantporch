import { createAdminClient } from "@/lib/supabase/admin";
import { NextRequest, NextResponse } from "next/server";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { token, ...formData } = body;

    if (!token) {
      return NextResponse.json({ error: "Missing token" }, { status: 400 });
    }

    // Applicants are anonymous, so RLS would block a session-based client.
    // The 64-char random token is the capability check.
    const supabase = createAdminClient();

    // Validate the token exists and is a public link placeholder
    const { data: existing } = await supabase
      .from("rp_tenant_applications")
      .select("id, property_id, landlord_id, is_public_link, status, first_name")
      .eq("application_url_token", token)
      .eq("is_public_link", true)
      .single();

    if (!existing) {
      return NextResponse.json({ error: "Invalid application link" }, { status: 404 });
    }

    // Get client info
    const ip = req.headers.get("x-forwarded-for") ?? req.headers.get("x-real-ip") ?? "unknown";
    const userAgent = req.headers.get("user-agent") ?? "unknown";

    // The form posts its state with camelCase keys (see application-form.tsx).
    const f = formData as Record<string, any>;
    const str = (v: unknown) =>
      typeof v === "string" && v.trim() ? v.trim() : null;
    const num = (v: unknown) =>
      v === null || v === undefined || v === "" || isNaN(Number(v))
        ? null
        : Number(v);

    const firstName = str(f.firstName);
    const lastName = str(f.lastName);
    const email = str(f.email);
    if (!firstName || !lastName || !email) {
      return NextResponse.json(
        { error: "First name, last name and email are required" },
        { status: 400 }
      );
    }

    // Occupants: [{ name, employment_status, occupation }]
    const occupants = Array.isArray(f.occupants)
      ? f.occupants
          .filter((o: any) => o && typeof o.name === "string" && o.name.trim())
          .map((o: any) => ({
            name: o.name.trim(),
            employment_status: str(o.employment_status),
            occupation: str(o.occupation),
          }))
      : [];

    const applicationData = {
      first_name: firstName,
      last_name: lastName,
      email,
      phone: str(f.phone),
      date_of_birth: str(f.dateOfBirth),
      current_address: str(f.currentAddress),
      current_landlord_name: str(f.currentLandlordName),
      current_landlord_phone: str(f.currentLandlordPhone),
      current_landlord_email: str(f.currentLandlordEmail),
      current_rent: num(f.currentMonthlyRent),
      current_lease_end: str(f.leaseEndDate),
      reason_for_leaving: str(f.reasonForLeaving),
      previous_address: str(f.previousAddress),
      previous_landlord_name: str(f.previousLandlordName),
      previous_landlord_phone: str(f.previousLandlordPhone),
      previous_landlord_email: str(f.previousLandlordEmail),
      employer_name: str(f.employerName),
      job_title: str(f.jobTitle),
      employer_address: str(f.employerAddress),
      employer_phone: str(f.employerPhone),
      employment_duration: str(f.employmentDuration),
      monthly_income: num(f.monthlyIncome),
      additional_income: num(f.additionalIncomeAmount),
      additional_income_description: str(f.additionalIncomeDescription),
      has_been_evicted: f.hasBeenEvicted === true,
      eviction_details: str(f.evictionDetails),
      has_filed_bankruptcy: f.hasFiledBankruptcy === true,
      bankruptcy_details: str(f.bankruptcyDetails),
      number_of_occupants: num(f.numberOfOccupants) ?? Math.max(occupants.length, 1),
      occupant_names: occupants,
      has_pets: f.hasPets === true,
      pet_details: str(f.petDetails),
      is_smoker: f.isSmoker === true,
      has_vehicle: f.hasVehicle === true,
      vehicle_details: str(f.vehicleDetails),
      move_in_date: str(f.desiredMoveInDate),
      desired_lease_term: str(f.desiredLeaseTerm),
      personal_reference_name: str(f.personalRefName),
      personal_reference_phone: str(f.personalRefPhone),
      personal_reference_relationship: str(f.personalRefRelationship),
      consent_credit_check: f.consentCreditCheck === true,
      consent_reference_check: f.consentReferenceCheck === true,
      consent_background_check: f.consentBackgroundCheck === true,
      consent_pipa: f.consentPIPA === true,
      applicant_signature: str(f.signatureFullName),
      signature_date: new Date().toISOString().split("T")[0],
      ip_address: ip,
      user_agent: userAgent,
      status: "submitted",
    };

    // A link may be shared with more than one applicant. The first submission
    // fills the placeholder row; later ones get their own row (and token) so
    // an earlier application is never overwritten.
    let applicationId = existing.id as string;
    let confirmationToken = token as string;
    let updateError;
    if (!existing.first_name) {
      ({ error: updateError } = await supabase
        .from("rp_tenant_applications")
        .update(applicationData)
        .eq("id", existing.id));
    } else {
      const { data: created, error } = await supabase
        .from("rp_tenant_applications")
        .insert({
          ...applicationData,
          property_id: existing.property_id,
          landlord_id: existing.landlord_id,
          is_public_link: false,
        })
        .select("id, application_url_token")
        .single();
      updateError = error;
      if (created) {
        applicationId = created.id;
        confirmationToken = created.application_url_token;
      }
    }

    if (updateError) {
      console.error("Application submit error:", updateError);
      return NextResponse.json({ error: "Failed to submit application" }, { status: 500 });
    }

    // Notify landlord
    await supabase.from("rp_notifications").insert({
      user_id: existing.landlord_id,
      type: "general",
      title: "New Application Received",
      body: `${firstName} ${lastName} submitted a rental application.`,
      link: `/admin/applications/${applicationId}`,
    });

    return NextResponse.json({ success: true, applicationId, token: confirmationToken });
  } catch (err) {
    console.error("Application submit error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
