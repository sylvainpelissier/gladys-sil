# SiL Lausanne

Track your **Services Industriels de Lausanne (SiL) smart electricity meter**
in Gladys: grid consumption every 30 minutes, priced by Gladys with your
energy contract, and the solar feed-in (refoulement).

> Data comes from the SiL "Ma consommation" portal, which publishes the meter
> readings with a delay of **one day or more** (sometimes weeks): this is not
> real-time metering. Self-consumed solar energy is **not** measured by the
> meter, so only grid import and grid export are known.

## Requirements

- A SiL Lausanne account with a smart meter ("Ma consommation" section).
- Gladys >= 5.2.0 (energy contracts).

## Configuration

1. **Account.** Enter the **email** and **password** of your lausanne.ch
   account. The integration logs in by itself, and logs in again when the
   portal session expires. The password is only sent to `www.lausanne.ch`,
   never logged, and kept in the Gladys configuration only.
2. **Contract.** If your account holds several SiL contracts (for example
   after a move), enter the **contract reference** of the current one (shown
   in the contract selector at the top of the portal): the portal only returns
   the readings of the activated contract. Otherwise leave it empty.
3. Enter your `Meter device id` (the `deviceId` of the portal page; it only
   names the device in Gladys, never change it afterwards) and your
   `Logical register numbers` (in a `diamond-smart-data` request of the
   portal page, filter `dvLogicalregisternumber`).
4. Click **Test the SiL connection**: it shows the newest day available.
5. In **Discovery**, add the **Compteur SiL Lausanne** device.
6. Click **Import the full history (backfill)** to load the available past.
   A long history goes on in the background after the button answers.

## Cost: your energy contract

The integration computes **no cost**. Create your contract in Gladys and
attach it to this meter:

1. Open **Energy Monitoring → Contracts → Create**.
2. **Meter:** select the **Compteur SiL Lausanne** device.
3. **Template / parameters:** pick or describe your SiL tariff, with its
   peak (HP) and off-peak (HC) hours and prices.

Gladys then prices every 30-minute slot of **Grid consumption (30 min)** with
the contract, HP and HC hours included, and shows it in the energy widgets. A
reading published late by SiL is priced when it arrives.

## Device and features

One **Compteur SiL Lausanne** device with:

| Feature                   | Category / type                            | Role                           |
| ------------------------- | ------------------------------------------ | ------------------------------ |
| Grid consumption (30 min) | energy-sensor / thirty-minutes-consumption | HP + HC import, priced         |
| Grid feed-in (index)      | grid-sensor / output-index                 | cumulative refoulement (daily) |

The newest day published by SiL is often incomplete: the integration
re-publishes it at the next sync until it is complete.

### Updating from an earlier version

Earlier versions published cumulative indexes and their own cost. Those
features are no longer fed: in **Discovery**, update the device to get the new
**Grid consumption (30 min)** feature (and delete the old features if you wish),
then click **Import the full history** again.

## Login problems

- **"Login failed, check the email and password":** the portal refused the
  credentials. The integration stops trying until you change them (so the
  hourly sync cannot lock your account); **Test the SiL connection** retries
  on demand.
- **"Unexpected login step":** the portal probably asks you to accept new
  terms of use. Log in once in a browser, accept them, then test again.

Already-imported history is kept; the sync resumes where it stopped.

### Without storing your password

You can leave the email and password empty and paste a **session cookie**
instead: log in to the portal, open a period in "Ma consommation", open the
developer tools (F12) → **Network** → a `diamond-smart-data` request →
right-click → **Copy** → the `Cookie:` request header. This cookie expires
after a few days and must then be pasted again. It is ignored when an email
and password are set.
